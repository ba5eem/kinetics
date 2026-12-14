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
    public static let disclosureVersion = "2026-12-14"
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

    /// The code in a link the coach's QR code shows: `https://host[:port]/enroll#CODE`. The code is in the
    /// fragment, which is never sent to a server. Returns the server (validated by the same `ServerAddress` policy
    /// as a typed address: HTTPS, or HTTP only to a loopback address for development) and the normalized code, or
    /// nil for anything else (#178). Permitted components: scheme, host, optional port, the path `/enroll` (or
    /// `/enroll/`) and the code as the fragment. A user, password or query is refused, never silently dropped.
    public static func parseLink(_ text: String) -> (server: ServerAddress, code: String)? {
        guard let parts = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = parts.scheme?.lowercased(), let host = parts.host, !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.query == nil,
              parts.path == "/enroll" || parts.path == "/enroll/",
              let fragment = parts.fragment, shapeOK(fragment)
        else { return nil }
        var origin = URLComponents()
        origin.scheme = scheme
        origin.host = host
        origin.port = parts.port
        guard let base = origin.url, let server = ServerAddress(base) else { return nil }
        return (server, normalize(fragment))
    }
}

/// UTC timestamps as the server writes and reads them (ISO 8601 with milliseconds and `Z`).
///
/// Formatting and parsing are done by hand on whole calendar fields, so the result never depends on a platform
/// formatter's leniency (#175, #176):
/// - `format` returns nil for a date that is not finite or lies outside `supported` (years 0000–9999, the four-digit
///   years the server's `z.iso.datetime` accepts); it never traps, whatever the `Date` holds.
/// - `parse` accepts exactly the forms the server's `z.iso.datetime({ offset: true })` accepts:
///   `YYYY-MM-DDTHH:MM:SS`, optional `.` and one or more fraction digits, then `Z` or `±HH:MM`. The whole string must
///   be consumed, and the calendar fields must exist (no 30 February, no hour 24, no leap second 60). The shared
///   fixture `Fixtures/times.json` pins both sides to the same answers.
public enum WireTime {
    /// Seconds since 1970 of 0000-01-01T00:00:00.000Z and 9999-12-31T23:59:59.999Z.
    public static let supported: ClosedRange<TimeInterval> = -62_167_219_200 ... 253_402_300_799.999

    /// "2026-12-13T01:02:03.456Z". Milliseconds are rounded, not truncated (a Double of seconds cannot hold .123
    /// exactly). nil when the date is not finite or outside `supported` after rounding.
    public static func format(_ date: Date) -> String? {
        let raw = date.timeIntervalSince1970 * 1000
        guard raw.isFinite else { return nil }
        let rounded = raw.rounded()
        // Checked against the range in Double before any integer conversion, so no conversion can trap.
        guard rounded >= supported.lowerBound * 1000, rounded <= (supported.upperBound * 1000).rounded() else { return nil }
        let ms = Int64(rounded)
        let (seconds, fraction) = floorDivide(ms, 1000)
        let (days, secondOfDay) = floorDivide(seconds, 86_400)
        let (y, m, d) = civil(fromDays: days)
        let hh = secondOfDay / 3600, mm = secondOfDay % 3600 / 60, ss = secondOfDay % 60
        return pad(y, 4) + "-" + pad(m, 2) + "-" + pad(d, 2) + "T" + pad(hh, 2) + ":" + pad(mm, 2) + ":" + pad(ss, 2)
            + "." + pad(fraction, 3) + "Z"
    }

    /// The date of a complete, valid wire timestamp, or nil (trailing characters, impossible calendar values, a
    /// missing or incomplete zone, or any other form).
    public static func parse(_ s: String) -> Date? {
        let b = Array(s.utf8)
        var i = 0
        func digits(_ n: Int) -> Int? {
            guard i + n <= b.count else { return nil }
            var v = 0
            for k in i..<(i + n) {
                guard (48...57).contains(b[k]) else { return nil }
                v = v * 10 + Int(b[k] - 48)
            }
            i += n
            return v
        }
        func literal(_ c: Character) -> Bool {
            guard i < b.count, b[i] == c.asciiValue else { return false }
            i += 1
            return true
        }
        guard let year = digits(4), literal("-"), let month = digits(2), literal("-"), let day = digits(2),
              literal("T"), let hour = digits(2), literal(":"), let minute = digits(2), literal(":"),
              let second = digits(2) else { return nil }
        var fraction = 0.0
        if literal(".") {
            var scale = 0.1, count = 0
            while i < b.count, (48...57).contains(b[i]) {
                fraction += Double(b[i] - 48) * scale
                scale /= 10; count += 1; i += 1
            }
            guard count > 0 else { return nil }
        }
        var offsetSeconds = 0
        if literal("Z") {
            // UTC
        } else if i < b.count, b[i] == UInt8(ascii: "+") || b[i] == UInt8(ascii: "-") {
            let sign = b[i] == UInt8(ascii: "-") ? -1 : 1
            i += 1
            guard let oh = digits(2), literal(":"), let om = digits(2), oh <= 23, om <= 59 else { return nil }
            offsetSeconds = sign * (oh * 3600 + om * 60)
        } else {
            return nil
        }
        guard i == b.count else { return nil } // the whole string, nothing after the zone
        guard (1...12).contains(month), (1...daysIn(month: month, year: year)).contains(day),
              hour <= 23, minute <= 59, second <= 59 else { return nil }
        let days = Self.days(fromCivil: year, month, day)
        let whole = Double(days) * 86_400 + Double(hour * 3600 + minute * 60 + second) - Double(offsetSeconds)
        return Date(timeIntervalSince1970: whole + fraction)
    }

    // MARK: - Calendar arithmetic (proleptic Gregorian, H. Hinnant's days-from-civil algorithms)

    static func isLeap(_ y: Int) -> Bool { (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 }

    static func daysIn(month: Int, year: Int) -> Int {
        switch month {
        case 2: isLeap(year) ? 29 : 28
        case 4, 6, 9, 11: 30
        default: 31
        }
    }

    static func days(fromCivil y0: Int, _ m: Int, _ d: Int) -> Int64 {
        let y = Int64(m <= 2 ? y0 - 1 : y0)
        let era = (y >= 0 ? y : y - 399) / 400
        let yoe = y - era * 400
        let mp = Int64((m + 9) % 12)
        let doy = (153 * mp + 2) / 5 + Int64(d) - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146_097 + doe - 719_468
    }

    static func civil(fromDays z0: Int64) -> (Int64, Int64, Int64) {
        let z = z0 + 719_468
        let era = (z >= 0 ? z : z - 146_096) / 146_097
        let doe = z - era * 146_097
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        let mp = (5 * doy + 2) / 153
        let d = doy - (153 * mp + 2) / 5 + 1
        let m = mp < 10 ? mp + 3 : mp - 9
        return (yoe + era * 400 + (m <= 2 ? 1 : 0), m, d)
    }

    static func floorDivide(_ a: Int64, _ b: Int64) -> (Int64, Int64) {
        let q = a >= 0 ? a / b : (a - (b - 1)) / b
        return (q, a - q * b)
    }

    static func pad(_ v: Int64, _ width: Int) -> String {
        let s = String(v)
        return s.count >= width ? s : String(repeating: "0", count: width - s.count) + s
    }
}
