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
    /// The next telemetry sequence number before P08-R01; read only to migrate an older item (see `durable`).
    var nextSeq: Int = 0
    /// The recording's durable state for this enrollment (#170, #206): whether it was started or stopped for good,
    /// and the sequence numbers reserved before sending. Absent in items written before P08-R01.
    var recording: DurableRecordingState?

    /// The durable state, migrating an older item (its `nextSeq` was the only record of sent numbers).
    var durable: DurableRecordingState {
        var d = recording ?? DurableRecordingState()
        d.reservedSeq = max(d.reservedSeq, nextSeq)
        return d
    }
}

/// A Keychain failure, in words. `isSimulatorRestriction`: the expected case of a Simulator or unsigned test host
/// without Keychain access (`errSecMissingEntitlement`), as opposed to an unexpected failure on a device.
nonisolated struct KeychainError: LocalizedError, Equatable, Sendable {
    let status: OSStatus
    var isSimulatorRestriction: Bool { status == errSecMissingEntitlement }
    /// The phone is locked and has not been unlocked since it started (`errSecInteractionNotAllowed`).
    var isLocked: Bool { status == errSecInteractionNotAllowed }
    var errorDescription: String? {
        if isLocked { return "the phone is locked; unlock it and try again" }
        if isSimulatorRestriction { return "this build has no Keychain access (Simulator or unsigned test host)" }
        if status == errSecItemNotFound { return "this phone no longer holds the pass for this recording" }
        return "Keychain error \(status)"
    }
}

/// The pass could not be read: kept, never treated as absent (#224).
nonisolated enum CredentialLoadError: Error, Equatable, Sendable {
    case unavailable(KeychainError)
    case damaged
}

nonisolated enum CredentialStore {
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
        guard status == errSecSuccess else { throw KeychainError(status: status) }
    }

    /// The saved join, or nil only when there genuinely is none (`errSecItemNotFound`). Any other failure (the
    /// phone locked since restart, a Keychain error, an unreadable item) throws, so the caller keeps the recording
    /// instead of erasing it (#224).
    static func load() throws -> ActiveJoin? {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                    kSecAttrAccount as String: account, kSecReturnData as String: true,
                                    kSecMatchLimit as String: kSecMatchLimitOne]
        var out: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &out)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw CredentialLoadError.unavailable(KeychainError(status: status)) }
        guard let data = out as? Data, let join = try? JSONDecoder().decode(ActiveJoin.self, from: data) else {
            throw CredentialLoadError.damaged
        }
        return join
    }

    /// Forget the session: done when the person finishes, and whenever recording stops for good.
    static func clear() {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                    kSecAttrService as String: service, kSecAttrAccount as String: account]
        SecItemDelete(query as CFDictionary)
    }
}

/// `DurableRecordingState` in the join's Keychain item, so it is bound to this enrollment and erased with it
/// (#170, #206). One synchronous Keychain write when recording starts, when it stops, and once per reserved block
/// of sequence numbers (`RecordingSession.reservationBlock`), from the recording actor, never per reading.
nonisolated struct KeychainStateStore: DurableStateStore {
    let join: ActiveJoin

    /// Writes only into this enrollment's own item: never re-creates a pass that was cleared, and never writes over
    /// another enrollment's pass (a late write from a recording that is over, #226).
    func save(_ state: DurableRecordingState) throws {
        let current: ActiveJoin?
        do { current = try CredentialStore.load() } catch CredentialLoadError.unavailable(let e) { throw e }
        guard let current, current.credential.sessionId == join.credential.sessionId,
              current.credential.deviceId == join.credential.deviceId else {
            throw KeychainError(status: errSecItemNotFound)
        }
        var saved = join
        saved.recording = state
        saved.nextSeq = state.reservedSeq
        try CredentialStore.save(saved)
    }
}
