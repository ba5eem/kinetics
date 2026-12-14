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

/// Events as Core Bluetooth reports them for one peripheral (#239: every event names its peripheral and service).
extension HeartRateStrap.Event {
    static func chars(_ list: [HeartRateStrap.Characteristic], id: String = "p1") -> Self { .characteristics(id: id, list) }
    static func hr(_ bytes: [UInt8], id: String = "p1") -> Self {
        .value(id: id, service: GATT.heartRateService, characteristic: GATT.heartRateMeasurement, bytes: bytes)
    }
    static func val(_ characteristic: String, _ bytes: [UInt8], id: String = "p1") -> Self {
        .value(id: id, service: GATT.service(of: characteristic)!, characteristic: characteristic, bytes: bytes)
    }
    static func hrOn(_ id: String = "p1") -> Self {
        .notifying(id: id, service: GATT.heartRateService, characteristic: GATT.heartRateMeasurement, on: true)
    }
}

extension HeartRateStrap.Command {
    static func sub(_ c: String, _ id: String = "p1") -> Self { .subscribe(peripheral: id, service: GATT.service(of: c)!, characteristic: c) }
    static func rd(_ c: String, _ id: String = "p1") -> Self { .read(peripheral: id, service: GATT.service(of: c)!, characteristic: c) }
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
        _ = s.handle(.chars([.init("2a37", notify: true), .init("2A38", read: true), .init("2A19", read: true)]), now: t0)
        _ = s.handle(.hrOn(), now: t0)
        return s
    }

    @Test func searchesOnlyWhenBluetoothIsOnAndKeepsTheListInDiscoveryOrder() {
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
        let commands = s.handle(.chars([
            .init("2A37", notify: true), .init("2A38", read: true), .init("2A19", notify: true, read: true),
            .init("2A29", read: true), .init("2A39"),
        ]), now: t0)
        #expect(commands == [.sub("2A37"), .rd("2A38"), .rd("2A19"), .sub("2A19"), .rd("2A29")])
        #expect(s.phase == .connected(ready: false)) // until the subscription is confirmed (#239)
        _ = s.handle(.hrOn(), now: t0)
        #expect(s.phase == .connected(ready: true))
        #expect(s.capabilities.heartRate && s.capabilities.bodyLocation && s.capabilities.battery && s.capabilities.batteryNotifies)
        _ = s.handle(.val("2A38", [1]), now: t0)
        _ = s.handle(.val("2A19", [64]), now: t0)
        _ = s.handle(.val("2A29", Array("Polar\0".utf8)), now: t0)
        #expect(StrapText.details(s) == "chest · battery 64 % · Polar")
        #expect(StrapText.status(s, now: t0) == "Connected · waiting for a reading")
    }

    @Test func aDeviceWithoutTheHeartRateServiceSaysSo() {
        var s = HeartRateStrap()
        _ = s.handle(.radio(.poweredOn), now: t0)
        _ = s.choose(id: "x", name: "Speaker", now: t0)
        _ = s.handle(.connected(id: "x"), now: t0)
        #expect(s.handle(.chars([.init("2A19", read: true)], id: "x"), now: t0) == [.rd("2A19", "x")])
        #expect(s.phase == .connected(ready: true) && !s.capabilities.heartRate)
        #expect(StrapText.status(s, now: t0) == "This device has no heart-rate service")
        #expect(s.reading(now: t0) == nil)
    }

    @Test func readingsAreFreshUsableAndLabelled() {
        var s = connected()
        _ = s.handle(.hr([0x16, 142, 0x00, 0x02]), now: at(10))
        #expect(s.reading(now: at(11))! == (bpm: 142, source: "ble.hrs"))
        #expect(StrapText.status(s, now: at(11)) == "142 bpm")
        #expect(s.capabilities.contactSensing == true && s.capabilities.rrIntervals == true && s.capabilities.energyExpended == false)
        // Stale after 3 s: no heart rate rather than an old one.
        #expect(s.reading(now: at(13.5)) == nil)
        #expect(StrapText.status(s, now: at(14)) == "No reading for 4 s")
        // No contact: unknown, never 0.
        _ = s.handle(.hr([0x04, 0]), now: at(20))
        #expect(s.reading(now: at(20)) == nil)
        #expect(StrapText.status(s, now: at(20)) == "No skin contact · moisten the strap")
        // Garbage is counted, not used.
        _ = s.handle(.hr([0x01, 0x50]), now: at(21))
        #expect(s.malformed == 1)
        var sim = connected(simulated: true)
        _ = sim.handle(.hr([0x00, 120]), now: at(1))
        #expect(sim.reading(now: at(1))?.source == "simulated.hrs")
        #expect(StrapText.details(sim).hasSuffix("simulated (synthetic)"))
    }

    @Test func reconnectsWhenTheStrapIsLostAndBacksOffAfterFailures() {
        var s = connected()
        _ = s.handle(.hr([0x00, 130]), now: at(1))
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
        _ = s.handle(.chars([.init("2A37", notify: true)]), now: at(30))
        _ = s.handle(.hrOn(), now: at(30))
        _ = s.handle(.hr([0x00, 128]), now: at(31))
        #expect(s.reading(now: at(31))?.bpm == 128)
    }

    @Test func bluetoothOffOrNotAllowedStopsReadingsAndResumesWithTheRememberedStrap() {
        var s = HeartRateStrap(remembered: (id: "p1", name: "Polar"))
        #expect(s.handle(.radio(.unauthorized), now: t0).isEmpty)
        #expect(s.phase == .unavailable(.unauthorized))
        #expect(StrapText.status(s, now: t0) == "Bluetooth not allowed for Kinetics (Settings)")
        #expect(s.handle(.radio(.poweredOn), now: at(1)) == [.connect("p1")])
        _ = s.handle(.connected(id: "p1"), now: at(1))
        _ = s.handle(.chars([.init("2A37", notify: true)]), now: at(1))
        _ = s.handle(.hrOn(), now: at(1))
        _ = s.handle(.hr([0x00, 100]), now: at(2))
        #expect(s.handle(.radio(.poweredOff), now: at(3)).isEmpty)
        #expect(s.reading(now: at(3)) == nil && StrapText.status(s, now: at(3)) == "Bluetooth is off")
        #expect(s.handle(.disconnected(id: "p1"), now: at(3)).isEmpty) // no reconnect while the radio is off
    }

    @Test func forgettingDisconnectsAndStopsHeartRate() {
        var s = connected()
        _ = s.handle(.hr([0x00, 130]), now: at(1))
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
        _ = s.handle(.hr([0x00, 151]), now: at(0))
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
        _ = s.handle(.chars([.init("2A37", notify: true)]), now: t0)
        _ = s.handle(.hrOn(), now: t0)
        _ = s.handle(.hr([0x00, 110]), now: at(1))
        #expect(s.pause() == [.disconnect("p1")])
        #expect(s.reading(now: at(1)) == nil && s.chosenID == "p1")
        #expect(s.handle(.disconnected(id: "p1"), now: at(2)).isEmpty) // no reconnect while paused
        #expect(s.handle(.connected(id: "p1"), now: at(3)) == [.disconnect("p1")])
    }
}

/// Audit batch ios-02: events scoped to the chosen peripheral, service and connection (#239), the session
/// boundary (#240) and state restoration (#241). Simulated Core Bluetooth callbacks only: no strap or iPhone.
@Suite struct StrapScopeTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    func at(_ s: Double) -> Date { t0.addingTimeInterval(s) }
    let allChars: [HeartRateStrap.Characteristic] = [.init("2A37", notify: true), .init("2A38", read: true),
                                                     .init("2A19", notify: true, read: true)]

    func ready(_ id: String) -> HeartRateStrap {
        var s = HeartRateStrap()
        _ = s.handle(.radio(.poweredOn), now: t0)
        _ = s.choose(id: id, name: id, now: t0)
        _ = s.handle(.connected(id: id), now: t0)
        _ = s.handle(.chars(allChars, id: id), now: t0)
        _ = s.handle(.hrOn(id), now: t0)
        return s
    }

    // MARK: #239

    @Test func lateEventsFromAnotherStrapChangeNothing() {
        var s = ready("A")
        _ = s.handle(.hr([0x00, 150], id: "A"), now: at(1))
        _ = s.forget()
        #expect(s.choose(id: "B", name: "B", now: at(2)) == [.connect("B")])
        // A's delayed notification, battery and discovery arrive while B is connecting and after it connects.
        _ = s.handle(.hr([0x00, 173], id: "A"), now: at(2.1))
        _ = s.handle(.val("2A19", [12], id: "A"), now: at(2.1))
        #expect(s.handle(.chars(allChars, id: "A"), now: at(2.2)).isEmpty) // no subscription to A again
        #expect(s.reading(now: at(2.2)) == nil && s.battery == nil && s.capabilities == .init())
        #expect(s.handle(.connected(id: "B"), now: at(3)) == [.discover("B")])
        _ = s.handle(.hr([0x00, 173], id: "A"), now: at(3.1))
        _ = s.handle(.hrOn("A"), now: at(3.1))
        #expect(s.handle(.chars(allChars, id: "A"), now: at(3.2)).isEmpty)
        #expect(s.phase == .connected(ready: false) && s.reading(now: at(3.2)) == nil)
        // B's own discovery: every command targets B and the service the characteristic belongs to.
        #expect(s.handle(.chars(allChars, id: "B"), now: at(4)) == [.sub("2A37", "B"), .rd("2A38", "B"), .rd("2A19", "B"), .sub("2A19", "B")])
        // B's value before its subscription is confirmed is not a reading.
        _ = s.handle(.hr([0x00, 99], id: "B"), now: at(4.5))
        #expect(s.reading(now: at(4.5)) == nil && s.phase == .connected(ready: false))
        _ = s.handle(.hrOn("B"), now: at(5))
        #expect(s.phase == .connected(ready: true))
        _ = s.handle(.hr([0x00, 173], id: "A"), now: at(5.1))
        #expect(s.reading(now: at(5.1)) == nil)
        _ = s.handle(.hr([0x00, 121], id: "B"), now: at(5.2))
        #expect(s.reading(now: at(5.3))?.bpm == 121)
        #expect(s.ignored >= 8)
    }

    @Test func onlyTheExpectedServiceInstanceIsUsed() {
        var s = HeartRateStrap()
        _ = s.handle(.radio(.poweredOn), now: t0)
        _ = s.choose(id: "B", name: nil, now: t0)
        _ = s.handle(.connected(id: "B"), now: t0)
        // A 2A37 under a vendor service is not the Heart Rate Service.
        let commands = s.handle(.chars([.init("2A37", service: "FFF0", notify: true), .init("2A37", notify: true)], id: "B"), now: t0)
        #expect(commands == [.sub("2A37", "B")])
        _ = s.handle(.hrOn("B"), now: t0)
        _ = s.handle(.value(id: "B", service: "FFF0", characteristic: "2A37", bytes: [0x00, 180]), now: at(1))
        #expect(s.reading(now: at(1)) == nil)
        _ = s.handle(.notifying(id: "B", service: "FFF0", characteristic: "2A37", on: false), now: at(1))
        _ = s.handle(.hr([0x00, 140], id: "B"), now: at(2))
        #expect(s.reading(now: at(2))?.bpm == 140)
    }

    @Test func aReconnectionNeedsItsOwnSubscription() {
        var s = ready("A")
        _ = s.handle(.hr([0x00, 130], id: "A"), now: at(1))
        #expect(s.handle(.disconnected(id: "A"), now: at(2)) == [.connect("A")])
        // A notification from the previous connection, delivered late.
        _ = s.handle(.hr([0x00, 131], id: "A"), now: at(2.5))
        #expect(s.handle(.connected(id: "A"), now: at(3)) == [.discover("A")])
        _ = s.handle(.hr([0x00, 132], id: "A"), now: at(3.1))
        #expect(s.reading(now: at(3.1)) == nil)
        #expect(s.handle(.chars(allChars, id: "A"), now: at(3.2)).count == 4)
        // A duplicate discovery answer and a duplicate didConnect: no second subscription, no rediscovery.
        #expect(s.handle(.chars(allChars, id: "A"), now: at(3.3)).isEmpty)
        #expect(s.handle(.connected(id: "A"), now: at(3.3)).isEmpty)
        _ = s.handle(.hrOn("A"), now: at(3.4))
        _ = s.handle(.hr([0x00, 133], id: "A"), now: at(3.5))
        #expect(s.reading(now: at(3.5))?.bpm == 133)
    }

    /// A recording omits heart rate and its source until B produces its own valid reading, then stores only B's.
    @Test func aRecordingStoresOnlyTheChosenStrapsHeartRate() {
        var s = ready("A")
        _ = s.handle(.hr([0x00, 173], id: "A"), now: at(0))
        _ = s.forget()
        _ = s.choose(id: "B", name: "B", now: at(0))
        var e = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: at(3600))
        _ = e.start(now: t0)
        func fix(_ t: Double) { e.ingest(LocationFix(timestamp: at(t), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5), now: at(t), hr: s.reading(now: at(t))) }
        _ = s.handle(.hr([0x00, 173], id: "A"), now: at(0.9))
        fix(1)
        _ = s.handle(.connected(id: "B"), now: at(1.5))
        _ = s.handle(.chars(allChars, id: "B"), now: at(1.6))
        _ = s.handle(.hr([0x00, 173], id: "A"), now: at(1.9))
        fix(2)
        _ = s.handle(.hrOn("B"), now: at(2.5))
        fix(3) // subscribed, but no reading of B's own yet
        _ = s.handle(.hr([0x00, 118], id: "B"), now: at(3.5))
        _ = s.handle(.hr([0x00, 173], id: "A"), now: at(3.6))
        fix(4)
        #expect(e.pending.map(\.hr) == [nil, nil, nil, 118])
        #expect(e.pending.map(\.source.hr) == [nil, nil, nil, "ble.hrs"])
    }

    // MARK: #240

    @Test func pausingDuringAScanStopsItAndLateResultsStartNothing() {
        var s = HeartRateStrap()
        _ = s.handle(.radio(.poweredOn), now: t0)
        #expect(s.search(now: t0) == [.startScan])
        _ = s.handle(.discovered(id: "B", name: "B", rssi: -50), now: at(1))
        #expect(s.pause() == [.stopScan])
        #expect(s.nearby.isEmpty && s.phase == .off)
        // A late discovery and a late choice from the list.
        _ = s.handle(.discovered(id: "B", name: "B", rssi: -50), now: at(2))
        #expect(s.nearby.isEmpty)
        #expect(s.choose(id: "B", name: "B", now: at(3)).isEmpty)
        #expect(s.paused && s.phase == .off && s.chosenID == "B")
        #expect(s.search(now: at(4)).isEmpty) // no scan outside a session
        #expect(s.tick(now: at(60)).isEmpty)
        #expect(s.handle(.connected(id: "B"), now: at(61)) == [.disconnect("B")])
        // A later valid session connects the remembered strap.
        #expect(s.resume() == [.connect("B")])
    }

    @Test func pausingCancelsAPendingRetry() {
        var s = ready("A")
        _ = s.handle(.disconnected(id: "A"), now: at(1))
        _ = s.handle(.failedToConnect(id: "A"), now: at(2))
        #expect(s.pause() == [.disconnect("A")])
        #expect(s.tick(now: at(10)).isEmpty)
        #expect(s.handle(.failedToConnect(id: "A"), now: at(11)).isEmpty && s.tick(now: at(30)).isEmpty)
        #expect(s.pause().isEmpty) // idempotent
    }

    @Test func bluetoothFollowsTheSessionNotTheScreen() {
        let expiry = at(3600)
        // Joined with a valid pass.
        #expect(SensorEligibility.allowed(passExpiry: expiry, passStopped: false, recording: nil, now: t0))
        // The pass expired while joined, or was stopped for good.
        #expect(!SensorEligibility.allowed(passExpiry: expiry, passStopped: false, recording: nil, now: expiry))
        #expect(!SensorEligibility.allowed(passExpiry: expiry, passStopped: true, recording: nil, now: t0))
        #expect(!SensorEligibility.allowed(passExpiry: nil, passStopped: false, recording: nil, now: t0))
        // Recording: yes. Stopped with readings still uploading (or a restored upload-only journal): no.
        #expect(SensorEligibility.allowed(passExpiry: expiry, passStopped: false, recording: true, now: t0))
        var e = RecordingEngine(sessionId: "s", deviceId: "d", credentialExpiry: expiry)
        _ = e.start(now: t0)
        e.setOnline(false, now: t0)
        e.ingest(LocationFix(timestamp: at(1), latitude: 21.26, longitude: -157.91, horizontalAccuracy: 5), now: at(1))
        e.stop(.stoppedByPerson)
        #expect(e.mayStillSend && e.status.queued == 1) // the queue stays available for upload
        #expect(!SensorEligibility.allowed(passExpiry: expiry, passStopped: false, recording: e.isRecording, now: at(2)))
    }

    // MARK: #241

    @Test func restoredLinksOutsideASessionAreCancelled() {
        // Paused (or expired) session; iOS restored the chosen A connected, an unchosen C connecting, and a scan.
        var s = HeartRateStrap(remembered: (id: "A", name: "A"), paused: true, sessionKnown: false)
        #expect(s.handle(.restored([.init(id: "A", state: .connected), .init(id: "C", state: .connecting)], scanning: true), now: t0).isEmpty)
        #expect(s.handle(.radio(.poweredOn), now: t0).isEmpty) // the session is not known yet
        #expect(s.pause() == [.stopScan, .disconnect("C"), .disconnect("A")])
        // Duplicate restoration and power callbacks only ever cancel; nothing connects or subscribes.
        #expect(s.handle(.radio(.poweredOn), now: at(1)).isEmpty)
        #expect(s.handle(.restored([.init(id: "A", state: .connected)], scanning: false), now: at(1)) == [.disconnect("A")])
        #expect(s.handle(.connected(id: "A"), now: at(2)) == [.disconnect("A")])
        #expect(s.handle(.chars(allChars, id: "A"), now: at(2)).isEmpty && s.reading(now: at(2)) == nil)
    }

    @Test func aRestoredScanWithoutASearchIsStoppedAndAnUnchosenLinkCancelled() {
        var s = HeartRateStrap(remembered: (id: "A", name: "A"), paused: true, sessionKnown: false)
        _ = s.handle(.restored([.init(id: "C", state: .connected)], scanning: true), now: t0)
        _ = s.handle(.radio(.poweredOn), now: t0)
        #expect(s.resume() == [.stopScan, .disconnect("C"), .connect("A")])
    }

    @Test func anAlreadyConnectedChosenStrapResumesWithoutASecondDidConnect() {
        var s = HeartRateStrap(remembered: (id: "A", name: "A"), paused: true, sessionKnown: false)
        _ = s.handle(.restored([.init(id: "A", state: .connected)], scanning: false), now: t0)
        #expect(s.handle(.radio(.poweredOn), now: t0).isEmpty)
        #expect(s.resume() == [.discover("A")]) // adopted: no connect
        #expect(s.phase == .connected(ready: false))
        // Duplicates: no second discovery or subscription.
        #expect(s.handle(.radio(.poweredOn), now: at(0.1)).isEmpty)
        #expect(s.handle(.restored([.init(id: "A", state: .connected)], scanning: false), now: at(0.1)).isEmpty)
        #expect(s.handle(.connected(id: "A"), now: at(0.2)).isEmpty)
        #expect(s.handle(.chars(allChars, id: "A"), now: at(0.3)).count == 4)
        #expect(s.handle(.chars(allChars, id: "A"), now: at(0.3)).isEmpty)
        _ = s.handle(.hrOn("A"), now: at(0.4))
        _ = s.handle(.hr([0x00, 141], id: "A"), now: at(0.5))
        #expect(s.reading(now: at(0.5))?.bpm == 141)
    }

    @Test func aPendingRestoredConnectionIsHandledOnce() {
        var s = HeartRateStrap(remembered: (id: "A", name: "A"), paused: true, sessionKnown: false)
        _ = s.handle(.restored([.init(id: "A", state: .connecting)], scanning: false), now: t0)
        _ = s.handle(.radio(.poweredOn), now: t0)
        #expect(s.resume().isEmpty) // Core Bluetooth's pending connect continues: not issued twice
        #expect(s.phase == .connecting)
        #expect(s.handle(.connected(id: "A"), now: at(1)) == [.discover("A")])
        #expect(s.handle(.connected(id: "A"), now: at(1.1)).isEmpty)
    }
}
