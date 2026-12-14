import Foundation

/// One position fix as Core Location reports it (`CLLocation`), copied into plain values so the mapping is
/// testable without Apple frameworks. Core Location marks an invalid value with a negative number (for example
/// `speed == -1` when speed is unknown); those become nil here and JSON null on the wire, never 0 (D-008).
public struct LocationFix: Equatable, Sendable {
    public var timestamp: Date
    public var latitude: Double
    public var longitude: Double
    /// `horizontalAccuracy`, metres. Negative: the coordinate is invalid.
    public var horizontalAccuracy: Double
    /// `speed`, m/s. Negative: unknown.
    public var speed: Double
    /// `speedAccuracy`, m/s. Negative: unknown.
    public var speedAccuracy: Double
    /// `course`, degrees true. Negative: unknown.
    public var course: Double
    /// `courseAccuracy`, degrees. Negative: unknown.
    public var courseAccuracy: Double
    /// `sourceInformation?.isSimulatedBySoftware`: the system believes software produced this location.
    public var isSimulatedBySoftware: Bool
    /// Approximate (reduced) accuracy granted instead of precise location.
    public var isReducedAccuracy: Bool

    public init(timestamp: Date, latitude: Double, longitude: Double, horizontalAccuracy: Double, speed: Double = -1,
                speedAccuracy: Double = -1, course: Double = -1, courseAccuracy: Double = -1,
                isSimulatedBySoftware: Bool = false, isReducedAccuracy: Bool = false) {
        self.timestamp = timestamp; self.latitude = latitude; self.longitude = longitude
        self.horizontalAccuracy = horizontalAccuracy; self.speed = speed; self.speedAccuracy = speedAccuracy
        self.course = course; self.courseAccuracy = courseAccuracy
        self.isSimulatedBySoftware = isSimulatedBySoftware; self.isReducedAccuracy = isReducedAccuracy
    }
}

/// Why a fix was not turned into a sample. Every rejection is counted and shown on the device, never hidden.
public enum FixRejection: String, Equatable, Sendable, CaseIterable {
    /// Negative accuracy or a coordinate outside WGS84 ranges.
    case invalidCoordinate
    /// The system says software produced the location (a simulator or spoofing tool). A real session records
    /// only what the device measured; synthetic data comes from phantom devices, labelled as such.
    case simulatedBySoftware
    /// Approximate location (kilometres): useless on a field and misleading on the coach's screen.
    case reducedAccuracy
    /// Accuracy worse than the server accepts (100 km).
    case accuracyOutOfRange
    /// Older than the last accepted fix: Core Location can deliver a cached fix first.
    case notNewer
    /// Measured before the person tapped Start (or before the recording continued after a relaunch): a cached
    /// position from before the authorized interval, even when it is delivered after Start (D-045).
    case beforeStart
    /// Measured too long before it was delivered (`RecordingEngine.Config.maxFixAge`): an old cached position.
    case stale
    /// Measured later than the moment it was delivered (beyond `RecordingEngine.Config.maxFutureSkew`): a clock
    /// fault. Refused before it can become the ordering watermark (#210).
    case future
    /// The fix's time is not finite or outside the years the wire format can carry (#175).
    case invalidTime
    /// The next sequence number is outside what the server accepts (`Sample.seqRange`, #177). Nothing more can
    /// be recorded with this enrollment.
    case sequenceExhausted
}

public enum FixMapping {
    /// Provenance string for positions from Core Location on an iPhone.
    public static let positionSource = "ios.corelocation"

    /// Turns one fix into a sample, or says why not. `previous` is the time of the last accepted fix.
    /// `simulatorBuild`: the app runs in the iOS Simulator, where every location is simulated. Those fixes are
    /// then accepted and the sample is labelled synthetic; a real device never sets it.
    public static func sample(from fix: LocationFix, seq: Int, previous: Date?, battery: Double? = nil,
                              hr: (bpm: Double, source: String)? = nil,
                              simulatorBuild: Bool = false) -> Result<Sample, FixRejectionError> {
        guard Sample.seqRange.contains(seq) else { return .failure(.init(.sequenceExhausted)) }
        guard WireTime.format(fix.timestamp) != nil else { return .failure(.init(.invalidTime)) }
        guard fix.horizontalAccuracy >= 0, fix.latitude.isFinite, fix.longitude.isFinite,
              abs(fix.latitude) <= 90, abs(fix.longitude) <= 180 else { return .failure(.init(.invalidCoordinate)) }
        if fix.isSimulatedBySoftware && !simulatorBuild { return .failure(.init(.simulatedBySoftware)) }
        if fix.isReducedAccuracy { return .failure(.init(.reducedAccuracy)) }
        guard fix.horizontalAccuracy <= 100_000 else { return .failure(.init(.accuracyOutOfRange)) }
        if let previous, fix.timestamp <= previous { return .failure(.init(.notNewer)) }

        let speed = valid(fix.speed, max: 100)
        let speedAcc = speed == nil ? nil : valid(fix.speedAccuracy, max: 100)
        // Course has no meaning when standing still; Core Location reports -1 then, but guard 0 m/s too.
        var heading = (speed ?? 0) > 0 ? valid(fix.course, max: 360) : nil
        if heading == 360 { heading = 0 }
        let headingAcc = heading == nil ? nil : valid(fix.courseAccuracy, max: 360)
        // A heart rate goes with a label the server accepts (#184): a label with nothing usable left drops the heart
        // rate too, so a reading is never sent without its provenance and never invalidates the batch.
        let bpm = hr.flatMap { r -> (bpm: Double, source: String)? in
            guard (20...260).contains(r.bpm), let label = SampleSource.label(r.source) else { return nil }
            return (r.bpm, label)
        }
        return .success(Sample(
            seq: seq, t: fix.timestamp, lat: fix.latitude, lon: fix.longitude, hAcc: fix.horizontalAccuracy,
            speed: speed, speedAcc: speedAcc, heading: heading, headingAcc: headingAcc,
            hr: bpm?.bpm, battery: battery.flatMap { (0...1).contains($0) ? $0 : nil },
            source: SampleSource(position: positionSource, hr: bpm?.source),
            synthetic: simulatorBuild
        ))
    }

    /// A Core Location value that is known (non-negative, finite) and within the server's range, else nil.
    static func valid(_ v: Double, max: Double) -> Double? {
        v.isFinite && v >= 0 && v <= max ? v : nil
    }
}

public struct FixRejectionError: Error, Equatable, Sendable {
    public let reason: FixRejection
    public init(_ reason: FixRejection) { self.reason = reason }
}
