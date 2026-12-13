import Foundation
import Security
import KineticsCore

/// What this iPhone keeps about the session it joined: the device credential and what the screens show. One
/// Keychain item, `AfterFirstUnlockThisDeviceOnly` (readable while locked after the first unlock, so recording
/// continues on a locked phone; never moved to another device or a backup) [D-045]. Never in files or logs.
nonisolated struct ActiveJoin: Codable, Equatable, Sendable {
    var server: URL
    var organization: String
    var teamName: String?
    var credential: DeviceCredential
    /// The next telemetry sequence number, so a restarted recording never reuses one (the server would
    /// discard the new readings as duplicates).
    var nextSeq: Int = 0
}

enum CredentialStore {
    static let service = "org.cyclebyte.kinetics.athlete.join"
    static let account = "active"

    static func save(_ join: ActiveJoin) throws {
        let data = try JSONEncoder().encode(join)
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                    kSecAttrService as String: service, kSecAttrAccount as String: account]
        let update: [String: Any] = [kSecValueData as String: data,
                                     kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var status = SecItemUpdate(query as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query.merging(update) { $1 } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }

    static func load() -> ActiveJoin? {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                    kSecAttrAccount as String: account, kSecReturnData as String: true,
                                    kSecMatchLimit as String: kSecMatchLimitOne]
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return try? JSONDecoder().decode(ActiveJoin.self, from: data)
    }

    /// Forget the session: done when the person finishes, and whenever recording stops for good.
    static func clear() {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                    kSecAttrService as String: service, kSecAttrAccount as String: account]
        SecItemDelete(query as CFDictionary)
    }
}
