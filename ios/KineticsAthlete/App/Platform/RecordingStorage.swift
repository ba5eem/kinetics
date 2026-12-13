import Foundation
import KineticsCore

/// Where the recording is kept on this iPhone while it is being recorded and uploaded (P08-M04, D-048):
/// `Application Support/Recording`, excluded from iCloud and computer backups, with
/// `completeUntilFirstUserAuthentication` protection (encrypted until the phone is unlocked once after a restart,
/// then readable while locked, which background recording needs). Erased when the upload is done, when the
/// person leaves, and whenever recording stops for a reason the server would refuse.
enum RecordingStorage {
    static var directory: URL {
        let base = (try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                 appropriateFor: nil, create: true))
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("Recording", isDirectory: true)
    }

    /// A journal in the protected, unbacked-up directory (created if needed).
    static func journal() -> RecordingJournal {
        var dir = directory
        try? FileManager.default.createDirectory(
            at: dir, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)
        return RecordingJournal(directory: dir)
    }

    static func erase() { try? FileManager.default.removeItem(at: directory) }

    /// "1.2 MB of 64 MB" for the storage row.
    static func usage(_ bytes: Int) -> String {
        let f = ByteCountFormatter()
        f.countStyle = .file
        return "\(f.string(fromByteCount: Int64(bytes))) on this phone"
    }
}
