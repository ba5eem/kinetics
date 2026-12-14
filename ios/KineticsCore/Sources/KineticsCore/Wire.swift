import Foundation

// The JSON the app sends and receives. Field names and shapes follow `packages/telemetry` exactly: the server
// validates with `.strict()` schemas, so an unknown key or a missing required key fails the whole request.
// Unknown measurements are sent as JSON null, never 0 (D-008).

/// What a device can ever provide: distinguishes "not reported" from "not capable".
public struct Capabilities: Codable, Equatable, Sendable {
    public var position: Bool
    public var speed: Bool
    public var heading: Bool
    public var hr: Bool
    public var battery: Bool
    public init(position: Bool, speed: Bool, heading: Bool, hr: Bool, battery: Bool) {
        self.position = position; self.speed = speed; self.heading = heading; self.hr = hr; self.battery = battery
    }
}

/// Which sensor produced a sample's position and heart rate (provenance).
public struct SampleSource: Codable, Equatable, Sendable {
    public var position: String?
    public var hr: String?
    public init(position: String?, hr: String?) { self.position = position; self.hr = hr }

    /// The server's limit for each label (`z.string().max(64)`). zod 4.6 counts Unicode code points (Swift's
    /// `unicodeScalars`), not Swift `Character`s and not UTF-16 units (#184; checked 2026-12-14 in
    /// `zod/v4/core/checks.js`, and pinned by the shared fixture `Fixtures/sources.json`).
    public static let maxLabelLength = 64

    /// A provenance label as the server accepts it, or nil when nothing usable remains (#184). The same rule as
    /// the shared fixture `Fixtures/sources.json`: surrounding white space removed, canonically composed (NFC, so a
    /// decomposed "é" counts as one code point, as the precomposed one does), then cut at a character boundary so it
    /// is at most `maxLabelLength` code points. A character is never split, and an empty label is never sent.
    public static func label(_ raw: String) -> String? {
        let composed = raw.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping
        var out = ""
        var units = 0
        for character in composed {
            let n = character.unicodeScalars.count
            guard units + n <= maxLabelLength else { break }
            out.append(character)
            units += n
        }
        return out.isEmpty ? nil : out
    }

    /// Why this provenance cannot be sent (a label longer than the server accepts, or an empty one), or nil.
    public var wireProblem: String? {
        for (key, value) in [("position", position), ("hr", hr)] {
            guard let value else { continue }
            if value.isEmpty { return "source.\(key) is empty" }
            if value.unicodeScalars.count > Self.maxLabelLength {
                return "source.\(key) is longer than \(Self.maxLabelLength) code points"
            }
        }
        return nil
    }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(position, forKey: .position) // explicit null
        try c.encode(hr, forKey: .hr)
    }
}

/// One telemetry sample (`sampleSchema`). SI units: degrees, metres, m/s, bpm, 0–1.
///
/// Supported wire values (docs/ios/architecture.md §4): a sample carries a geographic pair (`lat`/`lon`, what the
/// phone records), a local field pair (`x`/`y`, metres, from phantoms and local positioning systems), or no
/// position; never one half of a pair and never both pairs (#179). Both pairs survive a decode and re-encode.
/// `seq` is in `Sample.seqRange` and `t` is a valid wire time (`WireTime`); anything else is refused when decoding
/// and when encoding (an `EncodingError`, never a trap: #175, #177).
public struct Sample: Codable, Equatable, Sendable {
    /// The sequence numbers the server accepts: non-negative integers up to JavaScript's `Number.MAX_SAFE_INTEGER`.
    public static let seqRange: ClosedRange<Int> = 0...9_007_199_254_740_991

    /// Per-device monotonic sequence number; the server deduplicates on session + device + seq.
    public var seq: Int
    /// Device-measured time, UTC.
    public var t: Date
    public var lat: Double?
    public var lon: Double?
    /// Local field-frame position, metres (never set by the phone; kept so a decoded sample is not altered).
    public var x: Double?
    public var y: Double?
    /// Horizontal accuracy radius, metres.
    public var hAcc: Double?
    /// Ground speed, m/s.
    public var speed: Double?
    public var speedAcc: Double?
    /// Course over ground, degrees true, [0, 360).
    public var heading: Double?
    public var headingAcc: Double?
    /// Heart rate, bpm.
    public var hr: Double?
    /// Battery level, 0–1.
    public var battery: Double?
    public var source: SampleSource
    /// True only for phantom (simulated) devices. An app recording a real person is never synthetic.
    public var synthetic: Bool

    public init(seq: Int, t: Date, lat: Double?, lon: Double?, hAcc: Double?, speed: Double?, speedAcc: Double?,
                heading: Double?, headingAcc: Double?, hr: Double?, battery: Double?, source: SampleSource, synthetic: Bool,
                x: Double? = nil, y: Double? = nil) {
        self.seq = seq; self.t = t; self.lat = lat; self.lon = lon; self.hAcc = hAcc; self.speed = speed
        self.speedAcc = speedAcc; self.heading = heading; self.headingAcc = headingAcc; self.hr = hr
        self.battery = battery; self.source = source; self.synthetic = synthetic; self.x = x; self.y = y
    }

    /// Why a sample cannot be put on the wire, or nil when it can: the same pair rules as `sampleSchema`.
    public var wireProblem: String? {
        if !Self.seqRange.contains(seq) { return "seq \(seq) is outside 0…\(Self.seqRange.upperBound)" }
        if WireTime.format(t) == nil { return "t is not a representable time" }
        if (lat == nil) != (lon == nil) { return "lat and lon must both be present or both be null" }
        if (x == nil) != (y == nil) { return "x and y must both be present or both be null" }
        if lat != nil && x != nil { return "send geographic (lat/lon) or local (x/y) coordinates, not both" }
        if let problem = source.wireProblem { return problem }
        return nil
    }

    enum CodingKeys: String, CodingKey { case seq, t, lat, lon, x, y, hAcc, speed, speedAcc, heading, headingAcc, hr, battery, source, synthetic }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        seq = try c.decode(Int.self, forKey: .seq)
        guard Self.seqRange.contains(seq) else {
            throw DecodingError.dataCorruptedError(forKey: .seq, in: c, debugDescription: "seq outside the wire range")
        }
        let ts = try c.decode(String.self, forKey: .t)
        guard let date = WireTime.parse(ts) else {
            throw DecodingError.dataCorruptedError(forKey: .t, in: c, debugDescription: "not an ISO 8601 time: \(ts)")
        }
        t = date
        lat = try c.decodeIfPresent(Double.self, forKey: .lat)
        lon = try c.decodeIfPresent(Double.self, forKey: .lon)
        x = try c.decodeIfPresent(Double.self, forKey: .x)
        y = try c.decodeIfPresent(Double.self, forKey: .y)
        hAcc = try c.decodeIfPresent(Double.self, forKey: .hAcc)
        speed = try c.decodeIfPresent(Double.self, forKey: .speed)
        speedAcc = try c.decodeIfPresent(Double.self, forKey: .speedAcc)
        heading = try c.decodeIfPresent(Double.self, forKey: .heading)
        headingAcc = try c.decodeIfPresent(Double.self, forKey: .headingAcc)
        hr = try c.decodeIfPresent(Double.self, forKey: .hr)
        battery = try c.decodeIfPresent(Double.self, forKey: .battery)
        source = try c.decodeIfPresent(SampleSource.self, forKey: .source) ?? SampleSource(position: nil, hr: nil)
        synthetic = try c.decode(Bool.self, forKey: .synthetic)
        if let problem = wireProblem {
            throw DecodingError.dataCorruptedError(forKey: .x, in: c, debugDescription: problem)
        }
    }

    public func encode(to encoder: Encoder) throws {
        if let problem = wireProblem {
            throw EncodingError.invalidValue(self, .init(codingPath: encoder.codingPath, debugDescription: problem))
        }
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(seq, forKey: .seq)
        try c.encode(WireTime.format(t), forKey: .t)
        try c.encode(lat, forKey: .lat)
        try c.encode(lon, forKey: .lon)
        try c.encode(x, forKey: .x)
        try c.encode(y, forKey: .y)
        try c.encode(hAcc, forKey: .hAcc)
        try c.encode(speed, forKey: .speed)
        try c.encode(speedAcc, forKey: .speedAcc)
        try c.encode(heading, forKey: .heading)
        try c.encode(headingAcc, forKey: .headingAcc)
        try c.encode(hr, forKey: .hr)
        try c.encode(battery, forKey: .battery)
        try c.encode(source, forKey: .source)
        try c.encode(synthetic, forKey: .synthetic)
    }
}

/// `POST /v1/telemetry` body (`telemetryBatchSchema`).
public struct TelemetryBatch: Codable, Equatable, Sendable {
    public var schema: String = Contract.telemetrySchemaID
    public var sessionId: String
    public var deviceId: String
    public var samples: [Sample]
    public init(sessionId: String, deviceId: String, samples: [Sample]) {
        self.sessionId = sessionId; self.deviceId = deviceId; self.samples = samples
    }
}

/// `202` answer to a telemetry batch.
public struct IngestResponse: Codable, Equatable, Sendable {
    public var accepted: Int
    public var duplicates: Int
    /// P08-M04: true when the session had already ended. Only samples measured before the end were taken; the
    /// device stops recording and may finish uploading what it measured before the end.
    public var sessionEnded: Bool?
    /// With `sessionEnded`: samples measured after the end, refused and not stored.
    public var afterEnd: Int?
    /// With `sessionEnded` (audit #228): samples measured before this device's authorized interval began,
    /// refused and not stored. Absent from older servers (counted as 0).
    public var beforeStart: Int?
}

// MARK: - Enrollment (P07-M04, docs/enrollment.md)

public enum ClientKind: String, Codable, Sendable { case browser, ios_app, watch, simulator, other }

/// What the device says about itself when it enrolls. Declared, not verified (see D-045 on device keys).
public struct EnrollingDevice: Codable, Equatable, Sendable {
    public var clientKind: ClientKind
    /// Coarse, for the coach: "iPhone · Kinetics app". Never a serial number, name or advertising id.
    public var clientLabel: String
    public var capabilities: Capabilities
    public var expectedIntervalS: Double
    public init(clientKind: ClientKind, clientLabel: String, capabilities: Capabilities, expectedIntervalS: Double) {
        self.clientKind = clientKind; self.clientLabel = clientLabel; self.capabilities = capabilities; self.expectedIntervalS = expectedIntervalS
    }
}

public struct Participant: Codable, Equatable, Sendable {
    public var label: String
    public var marker: String
    public init(label: String, marker: String) { self.label = label; self.marker = marker }
}

/// The tracking disclosure as the server sends it; the app shows exactly this text.
public struct TrackingDisclosure: Codable, Equatable, Sendable {
    public var version: String
    public var title: String
    public var items: [String]
}

/// `POST /v1/enroll/lookup` answer: what a code opens, shown before anything is shared.
public struct CodeLookup: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable { case invite, session_code }
    public enum Mode: String, Codable, Sendable { case roster, participants }
    public struct Choice: Codable, Equatable, Sendable {
        public var athleteId: String
        public var label: String
        public var jersey: String?
    }
    public var kind: Kind
    public var organization: String
    public var sessionName: String
    public var teamName: String?
    public var synthetic: Bool
    public var mode: Mode
    public var expiresAt: String
    public var invitee: Participant?
    public var choices: [Choice]
    public var disclosure: TrackingDisclosure
}

/// `POST /v1/enroll/claim` body (`claimSchema`). The two confirmations are always `true` (a positive-only wire
/// type): outside this module a request can only be built from a `ReviewedEnrollment`, which exists only after the
/// person confirmed this exact code, person and disclosure version on this device (#182).
public struct ClaimRequest: Encodable, Equatable, Sendable {
    public let code: String
    public let identityConfirmed = true
    public let disclosureVersion: String
    public let disclosureAcknowledged = true
    public let adultSelfTest: Bool
    public let athleteId: String?
    public let participant: Participant?
    public let device: EnrollingDevice

    /// Internal on purpose (#182): the contract tests build exact bodies with it; the app goes through
    /// `init(reviewed:device:)`.
    init(code: String, disclosureVersion: String, adultSelfTest: Bool = false, athleteId: String? = nil,
         participant: Participant? = nil, device: EnrollingDevice) {
        self.code = code; self.disclosureVersion = disclosureVersion; self.adultSelfTest = adultSelfTest
        self.athleteId = athleteId; self.participant = participant; self.device = device
    }

    /// The request for what the person reviewed and confirmed.
    public init(reviewed: ReviewedEnrollment, device: EnrollingDevice) {
        self.init(code: reviewed.code, disclosureVersion: reviewed.disclosureVersion, adultSelfTest: reviewed.adultSelfTest,
                  athleteId: reviewed.athleteId, participant: reviewed.participant, device: device)
    }

    enum CodingKeys: String, CodingKey { case code, identityConfirmed, disclosureVersion, disclosureAcknowledged, adultSelfTest, athleteId, participant, device }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(code, forKey: .code)
        try c.encode(identityConfirmed, forKey: .identityConfirmed)
        try c.encode(disclosureVersion, forKey: .disclosureVersion)
        try c.encode(disclosureAcknowledged, forKey: .disclosureAcknowledged)
        try c.encode(adultSelfTest, forKey: .adultSelfTest)
        // Optional keys are omitted, not null: the schema has them as optional, not nullable.
        try c.encodeIfPresent(athleteId, forKey: .athleteId)
        try c.encodeIfPresent(participant, forKey: .participant)
        try c.encode(device, forKey: .device)
    }
}

/// A device credential for one device in one session. Held in the Keychain, never in files or logs.
public struct DeviceCredential: Codable, Equatable, Sendable {
    public var sessionId: String
    public var sessionName: String
    public var deviceId: String
    public var label: String
    public var marker: String
    public var synthetic: Bool
    public var credential: String
    public var expiresAt: String

    public var expiry: Date? { WireTime.parse(expiresAt) }

    /// Whether this pass can still start a recording at `now` (#207). At or after its expiry it cannot (the same
    /// instant the recording gate uses), and an expiry that is not a valid wire time is never treated as a deadline.
    public func usability(now: Date) -> PassUsability {
        guard let expiry else { return .invalidExpiry }
        return now < expiry ? .usable(until: expiry) : .expired(at: expiry)
    }
}

/// Whether a joined pass can start recording (#207).
public enum PassUsability: Equatable, Sendable {
    case usable(until: Date)
    case expired(at: Date)
    /// The server's expiry cannot be read: the pass is unusable, never "valid forever".
    case invalidExpiry

    public var isUsable: Bool { if case .usable = self { true } else { false } }

    /// What the person is told when the pass cannot be used, with the way forward.
    public var problem: String? {
        switch self {
        case .usable: nil
        case .expired: "This phone's permission to join this session ran out, so it cannot start recording. Nothing was recorded with it since then. Ask your coach for a new code to join again."
        case .invalidExpiry: "The server gave this phone a pass whose end time cannot be read, so it cannot be used to record. Nothing was recorded. Ask your coach for a new code to join again."
        }
    }
}

/// What a claim or a poll returns.
public enum ClaimOutcome: Equatable, Sendable {
    /// Enrolled: the device may send until `expiresAt` or the session ends.
    case enrolled(DeviceCredential)
    /// A session-code join waiting for the coach: show `matchCode` and poll with `token`. The initial claim
    /// always carries the token (`KineticsClient.claim` refuses a reply without one, #181); a poll's pending answer
    /// omits it, and the caller keeps the token it already holds.
    case pending(token: String?, matchCode: String, expiresAt: String)
    case denied, expired, collected
}

extension ClaimOutcome: Decodable {
    enum CodingKeys: String, CodingKey { case status, token, matchCode, expiresAt }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch try c.decode(String.self, forKey: .status) {
        case "enrolled": self = .enrolled(try DeviceCredential(from: decoder))
        case "pending":
            self = .pending(token: try c.decodeIfPresent(String.self, forKey: .token),
                            matchCode: try c.decode(String.self, forKey: .matchCode),
                            expiresAt: try c.decode(String.self, forKey: .expiresAt))
        case "denied": self = .denied
        case "expired": self = .expired
        case "collected": self = .collected
        case let other:
            throw DecodingError.dataCorruptedError(forKey: .status, in: c, debugDescription: "unknown status \(other)")
        }
    }
}

/// The server's error body: `{ "error": "code" }`.
public struct APIErrorBody: Decodable, Equatable, Sendable {
    public var error: String
    public var seqs: [Int]?
}
