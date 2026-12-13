import Foundation

/// Constants shared with the server's wire format (`packages/telemetry`). `contract.json` in the tests pins both
/// sides to the same values: the Swift tests and `packages/telemetry/src/ios-contract.test.ts` read the same file.
public enum Contract {
    /// Identifier of the telemetry wire format (`TELEMETRY_SCHEMA_ID`).
    public static let telemetrySchemaID = "kinetics.telemetry/1"
    /// Most samples the server accepts in one request (`MAX_SAMPLES_PER_BATCH`).
    public static let maxSamplesPerBatch = 500
    /// The tracking disclosure this build shows (`TRACKING_DISCLOSURE.version`). The server refuses a claim with
    /// another version (`disclosure_changed`), so a changed text on the server stops an old app from enrolling
    /// until the person has read the new text, which the app takes from the lookup response.
    public static let disclosureVersion = "2026-12-13"
}

/// Enrollment codes, as `packages/telemetry/src/enrollment.ts` defines them.
public enum EnrollmentCode {
    /// No 0/O, 1/I/L or other look-alikes.
    public static let alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
    public static let inviteLength = 8
    public static let sessionCodeLength = 6

    /// What a person typed or a QR code held: upper case, without spaces or dashes.
    public static func normalize(_ s: String) -> String {
        String(s.uppercased().filter { !$0.isWhitespace && $0 != "-" })
    }

    /// True when the text has the shape of an invitation or session code (not whether it exists).
    public static func shapeOK(_ s: String) -> Bool {
        let c = normalize(s)
        return (c.count == inviteLength || c.count == sessionCodeLength) && c.allSatisfy { alphabet.contains($0) }
    }

    /// Grouped for reading aloud: ABCD-EFGH, ABC-DEF.
    public static func format(_ s: String) -> String {
        let c = normalize(s)
        guard c.count > 4 else { return c }
        let half = (c.count + 1) / 2
        return "\(c.prefix(half))-\(c.dropFirst(half))"
    }

    /// The code in a link the coach's QR code shows: `https://host/enroll#CODE`. The code is in the fragment,
    /// which is never sent to a server. Returns the server's base URL and the code, or nil for anything else.
    public static func parseLink(_ text: String) -> (server: URL, code: String)? {
        guard let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
              url.host != nil,
              url.path == "/enroll" || url.path == "/enroll/",
              let fragment = url.fragment, shapeOK(fragment),
              var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { return nil }
        parts.path = ""
        parts.query = nil
        parts.fragment = nil
        guard let base = parts.url else { return nil }
        return (base, normalize(fragment))
    }
}

/// UTC timestamps as the server writes and reads them (ISO 8601 with milliseconds and `Z`).
public enum WireTime {
    /// Milliseconds are rounded, not truncated (a Double of seconds cannot hold .123 exactly).
    public static func format(_ date: Date) -> String {
        let ms = Int64((date.timeIntervalSince1970 * 1000).rounded())
        let seconds = ms >= 0 ? ms / 1000 : (ms - 999) / 1000
        let fraction = ms - seconds * 1000
        let whole = Date(timeIntervalSince1970: TimeInterval(seconds)).formatted(Date.ISO8601FormatStyle())
        // "2026-12-13T01:02:03Z" → "2026-12-13T01:02:03.456Z"
        return String(whole.dropLast()) + "." + String(format: "%03d", Int(fraction)) + "Z"
    }

    public static func parse(_ s: String) -> Date? {
        (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(s))
            ?? (try? Date.ISO8601FormatStyle().parse(s))
    }
}
