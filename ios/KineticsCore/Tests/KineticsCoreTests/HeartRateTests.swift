import Foundation
import Testing
@testable import KineticsCore

/// P08-M05 (D-049): the Heart Rate Service format and the strap's connection rules.
@Suite struct HeartRateMeasurementTests {
    @Test func decodesEveryFieldOfTheFormat() throws {
        // uint8, contact supported but not detected, nothing else.
        #expect(try HeartRateMeasurement.parse([0x04, 0]).get() == HeartRateMeasurement(bpm: 0, contact: .notDetected))
        // uint8 72 bpm, no contact feature.
        #expect(try HeartRateMeasurement.parse([0x00, 72]).get() == HeartRateMeasurement(bpm: 72, contact: .notSupported))
        // uint16 300 (little-endian), contact detected, energy 513 kJ, two RR intervals (1024 = 1 s, 512 = 0.5 s).
        let m = try HeartRateMeasurement.parse([0x1F, 0x2C, 0x01, 0x01, 0x02, 0x00, 0x04, 0x00, 0x02]).get()
        #expect(m.bpm == 300 && m.contact == .detected && m.energyExpendedKJ == 513 && m.rrIntervals == [1, 0.5])
        // Reserved bits are ignored; a trailing odd byte is not an interval.
        let r = try HeartRateMeasurement.parse([0xF6, 150, 0x00, 0x04, 0x07]).get()
        #expect(r.bpm == 150 && r.contact == .detected && r.rrIntervals == [1])
    }

    @Test func rejectsShortValues() {
        #expect(HeartRateMeasurement.parse([]) == .failure(.empty))
        #expect(HeartRateMeasurement.parse([0x00]) == .failure(.truncated))
        #expect(HeartRateMeasurement.parse([0x01, 0x50]) == .failure(.truncated))
        #expect(HeartRateMeasurement.parse([0x08, 80, 0x01]) == .failure(.truncated))
    }

    @Test func onlyPlausibleReadingsWithContactAreUsable() {
        #expect(HeartRateMeasurement(bpm: 0, contact: .notSupported).usableBPM == nil)
        #expect(HeartRateMeasurement(bpm: 140, contact: .notDetected).usableBPM == nil)
        #expect(HeartRateMeasurement(bpm: 140, contact: .notSupported).usableBPM == 140)
        #expect(HeartRateMeasurement(bpm: 19, contact: .detected).usableBPM == nil)
        #expect(HeartRateMeasurement(bpm: 261, contact: .detected).usableBPM == nil)
        #expect(HeartRateMeasurement(bpm: 260, contact: .detected).usableBPM == 260)
    }

    @Test func batteryAndLocationAreUnknownRatherThanZero() {
        #expect(BatteryLevel.parse([80]) == 0.8)
        #expect(BatteryLevel.parse([0]) == 0)
        #expect(BatteryLevel.parse([101]) == nil)
        #expect(BatteryLevel.parse([]) == nil)
        #expect(BodySensorLocation.parse([1]) == .chest)
        #expect(BodySensorLocation.parse([7]) == nil)
        #expect(BodySensorLocation.parse([]) == nil)
    }

    @Test func theSimulatedStrapSpeaksTheStandardFormat() throws {
        let t0 = Date(timeIntervalSince1970: 1_800_000_000)
        let sim = SimulatedStrap(start: t0)
        for s in stride(from: 0.0, to: 600, by: 7) {
            let m = try HeartRateMeasurement.parse(sim.measurement(at: t0.addingTimeInterval(s))).get()
            #expect(m.contact == .detected && (95...155).contains(m.bpm) && m.rrIntervals.count == 1)
            #expect(abs(m.rrIntervals[0] - 60 / Double(m.bpm)) < 0.002)
        }
    }
}

@Suite struct HeartRateStrapTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    func at(_ s: Double) -> Date { t0.addingTimeInterval(s) }

    func connected(simulated: Bool = false) -> HeartRateStrap {
        var c = HeartRateStrap.Config()
        c.simulated = simulated
        var s = HeartRateStrap(config: c)
        _ = s.handle(.radio(.poweredOn), now: t0)
        _ = s.choose(id: "p1", name: "Polar H10 1234", now: t0)
        _ = s.handle(.connected(id: "p1"), now: t0)
        _ = s.handle(.characteristics([.init("2a37", notify: true), .init("2A38", read: true), .init("2A19", read: true)]), now: t0)
        return s
    }

    @Test func searchesOnlyWhenBluetoothIsOnAndListsByStrength() {
        var s = HeartRateStrap()
        #expect(s.search(now: t0).isEmpty) // radio not known yet
        #expect(s.handle(.radio(.poweredOn), now: t0) == [.startScan])
        #expect(s.phase == .searching)
        _ = s.handle(.discovered(id: "a", name: nil, rssi: -80), now: at(1))
        _ = s.handle(.discovered(id: "b", name: "HRM-Pro", rssi: -50), now: at(1))
        _ = s.handle(.discovered(id: "a", name: "Strap A", rssi: -40), now: at(2))
        #expect(s.nearby.map(\.id) == ["a", "b"] && s.nearby[0].name == "Strap A")
        _ = s.tick(now: at(17)) // "b" not heard for 16 s
        #expect(s.nearby.map(\.id) == ["a"])
        #expect(s.stopSearching() == [.stopScan] && s.phase == .off && s.nearby.isEmpty)
        #expect(StrapText.name(nil) == "Unnamed heart-rate sensor")
    }

    @Test func connectsDetectsCapabilitiesAndSubscribes() {
        var s = HeartRateStrap()
        _ = s.handle(.radio(.poweredOn), now: t0)
        _ = s.search(now: t0)
        _ = s.handle(.discovered(id: "p1", name: "Polar H10 1234", rssi: -60), now: t0)
        #expect(s.choose(id: "p1", name: "Polar H10 1234", now: t0) == [.stopScan, .connect("p1")])
        #expect(s.phase == .connecting)
        #expect(s.handle(.connected(id: "p1"), now: t0) == [.discover("p1")])
        #expect(s.phase == .connected(ready: false))
        let commands = s.handle(.characteristics([
            .init("2A37", notify: true), .init("2A38", read: true), .init("2A19", notify: true, read: true),
            .init("2A29", read: true), .init("2A39"),
        ]), now: t0)
        #expect(commands == [.subscribe("2A37"), .read("2A38"), .read("2A19"), .subscribe("2A19"), .read("2A29")])
        #expect(s.phase == .connected(ready: true))
        #expect(s.capabilities.heartRate && s.capabilities.bodyLocation && s.capabilities.battery && s.capabilities.batteryNotifies)
        _ = s.handle(.value(characteristic: "2A38", bytes: [1]), now: t0)
        _ = s.handle(.value(characteristic: "2A19", bytes: [64]), now: t0)
        _ = s.handle(.value(characteristic: "2A29", bytes: Array("Polar\0".utf8)), now: t0)
        #expect(StrapText.details(s) == "chest · battery 64 % · Polar")
        #expect(StrapText.status(s, now: t0) == "Connected · waiting for a reading")
    }

    @Test func aDeviceWithoutTheHeartRateServiceSaysSo() {
        var s = HeartRateStrap()
        _ = s.handle(.radio(.poweredOn), now: t0)
        _ = s.choose(id: "x", name: "Speaker", now: t0)
        _ = s.handle(.connected(id: "x"), now: t0)
        #expect(s.handle(.characteristics([.init("2A19", read: true)]), now: t0) == [.read("2A19")])
        #expect(s.phase == .connected(ready: false) && !s.capabilities.heartRate)
        #expect(s.reading(now: t0) == nil)
    }

    @Test func readingsAreFreshUsableAndLabelled() {
        var s = connected()
        _ = s.handle(.value(characteristic: "2A37", bytes: [0x16, 142, 0x00, 0x02]), now: at(10))
        #expect(s.reading(now: at(11))! == (bpm: 142, source: "ble.hrs"))
        #expect(StrapText.status(s, now: at(11)) == "142 bpm")
        #expect(s.capabilities.contactSensing == true && s.capabilities.rrIntervals == true && s.capabilities.energyExpended == false)
        // Stale after 3 s: no heart rate rather than an old one.
        #expect(s.reading(now: at(13.5)) == nil)
        #expect(StrapText.status(s, now: at(14)) == "No reading for 4 s")
        // No contact: unknown, never 0.
        _ = s.handle(.value(characteristic: "2A37", bytes: [0x04, 0]), now: at(20))
        #expect(s.reading(now: at(20)) == nil)
        #expect(StrapText.status(s, now: at(20)) == "No skin contact · moisten the strap")
        // Garbage is counted, not used.
        _ = s.handle(.value(characteristic: "2A37", bytes: [0x01, 0x50]), now: at(21))
        #expect(s.malformed == 1)
        var sim = connected(simulated: true)
        _ = sim.handle(.value(characteristic: "2A37", bytes: [0x00, 120]), now: at(1))
        #expect(sim.reading(now: at(1))?.source == "simulated.hrs")
        #expect(StrapText.details(sim).hasSuffix("simulated (synthetic)"))
    }

    @Test func reconnectsWhenTheStrapIsLostAndBacksOffAfterFailures() {
        var s = connected()
        _ = s.handle(.value(characteristic: "2A37", bytes: [0x00, 130]), now: at(1))
        #expect(s.handle(.disconnected(id: "p1"), now: at(2)) == [.connect("p1")])
        #expect(s.phase == .reconnecting && s.reconnects == 1 && s.reading(now: at(2)) == nil)
        #expect(StrapText.status(s, now: at(2)) == "Strap lost · reconnecting")
        // A failed attempt waits 2 s, then 4 s.
        #expect(s.handle(.failedToConnect(id: "p1"), now: at(3)).isEmpty)
        #expect(s.tick(now: at(4)).isEmpty)
        #expect(s.tick(now: at(5)) == [.connect("p1")])
        _ = s.handle(.failedToConnect(id: "p1"), now: at(6))
        #expect(s.tick(now: at(9)).isEmpty)
        #expect(s.tick(now: at(10)) == [.connect("p1")])
        // Back in range.
        #expect(s.handle(.connected(id: "p1"), now: at(30)) == [.discover("p1")])
        _ = s.handle(.characteristics([.init("2A37", notify: true)]), now: at(30))
        _ = s.handle(.value(characteristic: "2A37", bytes: [0x00, 128]), now: at(31))
        #expect(s.reading(now: at(31))?.bpm == 128)
    }

    @Test func bluetoothOffOrNotAllowedStopsReadingsAndResumesWithTheRememberedStrap() {
        var s = HeartRateStrap(remembered: (id: "p1", name: "Polar"))
        #expect(s.handle(.radio(.unauthorized), now: t0).isEmpty)
        #expect(s.phase == .unavailable(.unauthorized))
        #expect(StrapText.status(s, now: t0) == "Bluetooth not allowed for Kinetics (Settings)")
        #expect(s.handle(.radio(.poweredOn), now: at(1)) == [.connect("p1")])
        _ = s.handle(.connected(id: "p1"), now: at(1))
        _ = s.handle(.characteristics([.init("2A37", notify: true)]), now: at(1))
        _ = s.handle(.value(characteristic: "2A37", bytes: [0x00, 100]), now: at(2))
        #expect(s.handle(.radio(.poweredOff), now: at(3)).isEmpty)
        #expect(s.reading(now: at(3)) == nil && StrapText.status(s, now: at(3)) == "Bluetooth is off")
        #expect(s.handle(.disconnected(id: "p1"), now: at(3)).isEmpty) // no reconnect while the radio is off
    }

    @Test func forgettingDisconnectsAndStopsHeartRate() {
        var s = connected()
        _ = s.handle(.value(characteristic: "2A37", bytes: [0x00, 130]), now: at(1))
        #expect(s.forget() == [.disconnect("p1")])
        #expect(s.chosenID == nil && s.phase == .off && s.reading(now: at(1)) == nil)
        #expect(s.handle(.disconnected(id: "p1"), now: at(2)).isEmpty)
        // A late connection from another peripheral is refused.
        #expect(s.handle(.connected(id: "zz"), now: at(3)) == [.disconnect("zz")])
        // Choosing another strap drops the first.
        var t = connected()
        #expect(t.choose(id: "p2", name: nil, now: at(1)) == [.disconnect("p1"), .connect("p2")])
    }

    @Test func samplesCarryTheStrapsHeartRateWithItsSource() {
        var s = connected()
        _ = s.handle(.value(characteristic: "2A37", bytes: [0x00, 151]), now: at(0))
        var e = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: at(3600))
        _ = e.start(now: t0)
        let fix = LocationFix(timestamp: at(1), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5)
        e.ingest(fix, now: at(1), hr: s.reading(now: at(1)))
        let fix2 = LocationFix(timestamp: at(5), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5)
        e.ingest(fix2, now: at(5), hr: s.reading(now: at(5)))
        #expect(e.pending.map(\.hr) == [151, nil])
        #expect(e.pending.map(\.source.hr) == ["ble.hrs", nil])
    }

    @Test func noBluetoothLinkOutsideASession() {
        var s = HeartRateStrap(remembered: (id: "p1", name: "Polar"), paused: true)
        #expect(s.handle(.radio(.poweredOn), now: t0).isEmpty)
        #expect(StrapText.status(s, now: t0) == "Connects when you join a session")
        #expect(s.resume() == [.connect("p1")])
        _ = s.handle(.connected(id: "p1"), now: t0)
        _ = s.handle(.characteristics([.init("2A37", notify: true)]), now: t0)
        _ = s.handle(.value(characteristic: "2A37", bytes: [0x00, 110]), now: at(1))
        #expect(s.pause() == [.disconnect("p1")])
        #expect(s.reading(now: at(1)) == nil && s.chosenID == "p1")
        #expect(s.handle(.disconnected(id: "p1"), now: at(2)).isEmpty) // no reconnect while paused
        #expect(s.handle(.connected(id: "p1"), now: at(3)) == [.disconnect("p1")])
    }
}
