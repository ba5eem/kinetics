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
}

/// The school's own Kinetics server. Only HTTPS, except loopback addresses for development and tests: the
/// credential and the athlete's location must never travel in clear text (iOS App Transport Security agrees).
public struct ServerAddress: Equatable, Sendable {
    public let base: URL
    public init?(_ url: URL) {
        guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased() else { return nil }
        let loopback = host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]"
        guard scheme == "https" || (scheme == "http" && loopback) else { return nil }
        guard url.user == nil, url.password == nil else { return nil }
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

    public func claim(_ claim: ClaimRequest) async throws -> ClaimOutcome {
        try await call("v1/enroll/claim", body: claim)
    }

    /// Asks whether the coach has decided on a session-code join. The credential is issued on the first poll
    /// after approval, and only once.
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
            return SendClassifier.classify(status: status, body: data)
        } catch {
            return .retry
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
        do { return try JSONDecoder().decode(R.self, from: data) } catch { throw APIError(status: status, code: "unexpected_response") }
    }
}
