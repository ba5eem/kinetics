import Foundation
import KineticsCore

/// Where recordings are kept on this iPhone while they are recorded and uploaded (P08-M04, D-048):
/// `Application Support/Recording/<session>.<device>`, one directory per recording (#226), excluded from iCloud and
/// computer backups, with `completeUntilFirstUserAuthentication` protection (encrypted until the phone is unlocked
/// once after a restart, then readable while locked, which background recording needs). Erased when the upload is
/// done, when the person leaves, and whenever recording stops for a reason the server would refuse.
///
/// Nothing is written unless the directory's protection and backup exclusion were read back and confirmed, and each
/// file's protection class is checked after it is created or replaced (#230). There is no fallback location: when
/// Application Support is not available, the app says so and does not record.
///
/// Not tied to the main actor: the app reads a kept recording back in a background task at launch (#233).
nonisolated enum RecordingStorage {
    /// The root of all recordings, or an error when Application Support cannot be used.
    static func root() throws -> URL {
        do {
            let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                   appropriateFor: nil, create: true)
            return base.appendingPathComponent("Recording", isDirectory: true)
        } catch {
            throw RecordingStorageError.directoryUnavailable(error.localizedDescription)
        }
    }

    static func store() throws -> RecordingStore {
        RecordingStore(root: try root(), fileSystem: ProtectedFileSystem())
    }

    /// The journal of this pass's recording, its directory provisioned and verified (throws when it cannot be).
    /// Files an older build kept directly in the root are moved in first, so the restoration rules decide.
    static func journal(for credential: DeviceCredential) throws -> RecordingJournal {
        let store = try store()
        let dir = store.directory(sessionId: credential.sessionId, deviceId: credential.deviceId)
        try store.adoptLegacyFiles(into: dir)
        return try store.journal(sessionId: credential.sessionId, deviceId: credential.deviceId)
    }

    /// A new, empty journal for a recording that is starting.
    static func freshJournal(for credential: DeviceCredential) throws -> RecordingJournal {
        try store().freshJournal(sessionId: credential.sessionId, deviceId: credential.deviceId)
    }

    /// Removes every recording except `keep` (left over from earlier sessions). Throws when something remains.
    static func eraseAll(except keep: URL? = nil) throws {
        try store().removeAll(except: keep)
    }

    /// "1.2 MB of 64 MB" for the storage row.
    static func usage(_ bytes: Int) -> String {
        let f = ByteCountFormatter()
        f.countStyle = .file
        return "\(f.string(fromByteCount: Int64(bytes))) on this phone"
    }
}

/// iOS data protection and backup exclusion, verified by reading them back (#230).
nonisolated struct ProtectedFileSystem: RecordingFileSystem {
    static let protection = FileProtectionType.completeUntilFirstUserAuthentication

    func prepare(directory: URL) throws {
        let fm = FileManager.default
        do {
            try fm.createDirectory(at: directory, withIntermediateDirectories: true,
                                   attributes: [.protectionKey: Self.protection])
            // An existing directory keeps whatever class it had: set it explicitly.
            try fm.setAttributes([.protectionKey: Self.protection], ofItemAtPath: directory.path)
        } catch {
            throw RecordingStorageError.directoryUnavailable(error.localizedDescription)
        }
        // Excluded from backups: the recording root and this directory, each read back.
        for url in [directory.deletingLastPathComponent(), directory] {
            var target = url
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            do { try target.setResourceValues(values) } catch { throw RecordingStorageError.backupExclusionNotVerified }
            target.removeAllCachedResourceValues()
            guard (try? target.resourceValues(forKeys: [.isExcludedFromBackupKey]))?.isExcludedFromBackup == true else {
                throw RecordingStorageError.backupExclusionNotVerified
            }
        }
        try checkProtection(directory)
    }

    func verify(file: URL) throws {
        try checkProtection(file)
    }

    func remove(_ url: URL) throws {
        do { try FileManager.default.removeItem(at: url) } catch {}
        if FileManager.default.fileExists(atPath: url.path) {
            throw RecordingStorageError.removalFailed(file: url.lastPathComponent)
        }
    }

    /// The item must report the expected protection class. The Simulator may not report data protection at all;
    /// only there is a missing value accepted (a device that does not report it is treated as unverified).
    private func checkProtection(_ url: URL) throws {
        let reported = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.protectionKey] as? FileProtectionType
        #if targetEnvironment(simulator)
        if reported == nil { return }
        #endif
        guard reported == Self.protection else {
            throw RecordingStorageError.protectionNotVerified(file: url.lastPathComponent)
        }
    }
}
