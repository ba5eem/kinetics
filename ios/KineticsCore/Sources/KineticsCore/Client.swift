import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Sends one HTTP request. The app uses `URLSessionTransport`; tests use a fake.
public protocol HTTPTransport: Sendable {
    /// Returns the status and body, or throws when there was no HTTP answer.
    func send(_ request: URLRequest) async throws -> (status: Int, body: Data)
}

public struct URLSessionTransport: HTTPTransport {
    let session: URLSession
    public init(session: URLSession = .shared) { self.session = session }
    public func send(_ request: URLRequest) async throws -> (status: Int, body: Data) {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return (http.statusCode, data)
    }
}

public struct APIError: Error, Equatable, Sendable {
    /// HTTP status, or nil when there was no answer.
    public var status: Int?
    /// The server's error code, e.g. `code_not_found`, `disclosure_changed`, `too_many_attempts`.
    public var code: String
    public init(status: Int?, code: String) { self.status = status; self.code = code }

    /// A 2xx answer this client cannot read, or with a status it does not know.
    public static let unexpectedResponse = "unexpected_response"
    /// A pending answer to an initial claim without the polling token, match number or deadline (#181).
    public static let invalidPendingReply = "invalid_pending_reply"
}

/// The school's own Kinetics server. Only HTTPS, except loopback addresses for development and tests: the
/// credential and the athlete's location must never travel in clear text (iOS App Transport Security agrees).
/// The one policy for a typed address and a scanned QR link (`EnrollmentCode.parseLink`, #178): no user or
/// password, no query and no fragment.
public struct ServerAddress: Equatable, Sendable {
    public let base: URL
    public init?(_ url: URL) {
        guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased() else { return nil }
        let loopback = host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]"
        guard scheme == "https" || (scheme == "http" && loopback) else { return nil }
        guard url.user == nil, url.password == nil, url.query == nil, url.fragment == nil else { return nil }
        base = url
    }
    func url(_ path: String) -> URL { base.appendingPathComponent(path) }
}

/// The calls the app makes, in the order a person meets them: look up a code, claim it (or wait for the
/// coach), then send telemetry with the device credential.
public struct KineticsClient: Sendable {
    public let server: ServerAddress
    let transport: HTTPTransport

    public init(server: ServerAddress, transport: HTTPTransport = URLSessionTransport()) {
        self.server = server; self.transport = transport
    }

    public func lookup(code: String) async throws -> CodeLookup {
        try await call("v1/enroll/lookup", body: ["code": EnrollmentCode.normalize(code)])
    }

    /// Submits a reviewed enrollment (#182): the only public way to build a `ClaimRequest` is from a
    /// `ReviewedEnrollment`, so a claim always carries the code, person and disclosure version the person confirmed.
    ///
    /// The answer is checked for this operation (#181): a pending answer to an initial claim must carry a non-empty
    /// polling token, a match number and a valid deadline, or the reply is a contract error
    /// (`APIError.invalidPendingReply`), never a waiting screen the phone cannot continue from.
    public func claim(_ claim: ClaimRequest) async throws -> ClaimOutcome {
        let (status, outcome): (Int, ClaimOutcome) = try await callWithStatus("v1/enroll/claim", body: claim)
        if case .pending(let token, let match, let expiresAt) = outcome {
            guard let token, !token.isEmpty, !match.isEmpty, WireTime.parse(expiresAt) != nil else {
                throw APIError(status: status, code: APIError.invalidPendingReply)
            }
        }
        if case .collected = outcome { throw APIError(status: status, code: APIError.unexpectedResponse) }
        return outcome
    }

    /// The reviewed enrollment, submitted from this device's description (#182).
    public func claim(_ reviewed: ReviewedEnrollment, device: EnrollingDevice) async throws -> ClaimOutcome {
        try await claim(ClaimRequest(reviewed: reviewed, device: device))
    }

    /// Asks whether the coach has decided on a session-code join. The credential is issued on the first poll
    /// after approval, and only once. A pending answer may omit the token: keep the one from the claim (#181).
    public func poll(token: String) async throws -> ClaimOutcome {
        try await call("v1/enroll/poll", body: ["token": token])
    }

    /// Sends one batch with the device credential. Never throws: every result is a `SendOutcome`.
    public func send(_ batch: TelemetryBatch, credential: String) async -> SendOutcome {
        guard let body = try? encoder.encode(batch) else { return .stop(.rejectedByServer) }
        var req = request("v1/telemetry", body: body)
        req.setValue("Bearer \(credential)", forHTTPHeaderField: "Authorization")
        do {
            let (status, data) = try await transport.send(req)
            return SendClassifier.classify(status: status, body: data, submitted: batch.samples.count)
        } catch {
            return .retry
        }
    }

    /// Asks whether this device may still record in its session, without sending a reading (#204): the coach may
    /// have ended the session or removed the device while the phone had nothing to send. Never throws.
    public func checkSession(credential: String) async -> SessionCheck {
        var req = URLRequest(url: server.url("v1/device/session"), timeoutInterval: 20)
        req.httpMethod = "GET"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("Bearer \(credential)", forHTTPHeaderField: "Authorization")
        do {
            let (status, data) = try await transport.send(req)
            return SessionCheck.classify(status: status, body: data)
        } catch {
            return .unknown
        }
    }

    // MARK: -

    private var encoder: JSONEncoder { let e = JSONEncoder(); e.outputFormatting = [.sortedKeys]; return e }

    private func request(_ path: String, body: Data) -> URLRequest {
        var req = URLRequest(url: server.url(path), timeoutInterval: 20)
        req.httpMethod = "POST"
        req.httpBody = body
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        return req
    }

    private func call<B: Encodable, R: Decodable>(_ path: String, body: B) async throws -> R {
        try await callWithStatus(path, body: body).1
    }

    private func callWithStatus<B: Encodable, R: Decodable>(_ path: String, body: B) async throws -> (Int, R) {
        let (status, data): (Int, Data)
        do {
            (status, data) = try await transport.send(request(path, body: try encoder.encode(body)))
        } catch {
            throw APIError(status: nil, code: "network")
        }
        guard (200..<300).contains(status) else {
            let code = (try? JSONDecoder().decode(APIErrorBody.self, from: data))?.error ?? "http_\(status)"
            throw APIError(status: status, code: code)
        }
        do { return (status, try JSONDecoder().decode(R.self, from: data)) } catch { throw APIError(status: status, code: APIError.unexpectedResponse) }
    }
}

/// The answer to `KineticsClient.checkSession` (`GET /v1/device/session`, docs/ios/architecture.md §6).
public enum SessionCheck: Equatable, Sendable {
    /// The session is running and this device's credential is accepted.
    case active
    /// The session ended (`409 session_ended`) or is gone, or the device was removed (`404` with
    /// `session_not_found` / `device_not_registered`), or the credential was refused (`401`/`403`).
    case stop(StopReason)
    /// No answer, or one that does not say (offline, timeout, 5xx, an older server without this route).
    case unknown

    public static func classify(status: Int?, body: Data?) -> SessionCheck {
        guard let status else { return .unknown }
        let code = body.flatMap { try? JSONDecoder().decode(APIErrorBody.self, from: $0) }?.error
        switch status {
        case 200:
            struct Active: Decodable { var state: String }
            guard let body, let a = try? JSONDecoder().decode(Active.self, from: body), a.state == "active" else { return .unknown }
            return .active
        case 401, 403: return .stop(.credentialRefused)
        // Only the server's own codes stop recording: a plain 404 from an older server (no such route) does not.
        case 404 where code == "session_not_found" || code == "device_not_registered": return .stop(.sessionEnded)
        case 409 where code == "session_ended": return .stop(.sessionEnded)
        default: return .unknown
        }
    }

    /// Whether Start may go ahead after this answer. Unknown (offline) may: the local expiry still applies, the
    /// server refuses anything measured after the end, and the next reachable check or batch stops recording. A
    /// known end or removal may not.
    public var mayStart: Bool { if case .stop = self { false } else { true } }
}
