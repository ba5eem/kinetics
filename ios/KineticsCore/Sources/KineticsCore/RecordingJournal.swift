import Foundation

/// The recording kept on disk (P08-M04, D-048), so readings survive the app being ended, the phone restarting or a
/// crash, and a recording can continue with the same sequence numbers.
///
/// Two files in one directory that only this recording uses:
/// - `state.json`: a `RecordingSnapshot`, replaced atomically (write a new file, then rename).
/// - `queue.jsonl`: one JSON object per line, appended: `{"a":<sample>}` when a sample is recorded,
///   `{"r":[seq,…]}` when samples were sent or dropped. Replaying the lines gives the samples still waiting.
///   A line cut short by a crash is skipped and counted, never fatal. When most lines are removals, the file is
///   rewritten with only the waiting samples.
///
/// Foundation only, so it is tested on Linux. On iOS the files are written with
/// `completeFileProtectionUntilFirstUserAuthentication` (readable while the phone is locked after the first unlock,
/// which background recording needs); the app also excludes the directory from backups. Used only from the
/// `RecordingSession` actor, never from two places at once.
public final class RecordingJournal: @unchecked Sendable {
    public struct Loaded: Equatable, Sendable {
        public var snapshot: RecordingSnapshot
        public var queue: [Sample]
        /// Lines that could not be read (a write cut short by a crash).
        public var unreadableLines: Int
    }

    public let directory: URL
    /// Rewrite the queue file once this many removal lines have accumulated and they outnumber waiting samples.
    let compactAfter: Int
    private var removalLines = 0
    private var lastSnapshot: RecordingSnapshot?

    var stateURL: URL { directory.appendingPathComponent("state.json") }
    var queueURL: URL { directory.appendingPathComponent("queue.jsonl") }

    public init(directory: URL, compactAfter: Int = 600) {
        self.directory = directory
        self.compactAfter = compactAfter
    }

    #if os(iOS) || os(watchOS)
    static let atomicWrite: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
    static let plainWrite: Data.WritingOptions = [.completeFileProtectionUntilFirstUserAuthentication]
    #else
    static let atomicWrite: Data.WritingOptions = [.atomic]
    static let plainWrite: Data.WritingOptions = []
    #endif

    private let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys]
        return e
    }()

    private struct Line: Codable {
        var a: Sample?
        var r: [Int]?
    }

    // MARK: - Writing

    /// Records the queue changes and, if it changed, the snapshot. Call after every change to the engine.
    public func persist(_ changes: [QueueChange], snapshot: RecordingSnapshot, pending: [Sample]) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        // The snapshot first: it carries the next seq, so a crash before the queue is rewritten can never make a
        // later recording reuse a number (replaying the lines also recovers the highest seq seen).
        if snapshot != lastSnapshot {
            try encoder.encode(snapshot).write(to: stateURL, options: Self.atomicWrite)
            lastSnapshot = snapshot
        }
        if !changes.isEmpty {
            var cleared = false
            var data = Data()
            for change in changes {
                switch change {
                case .appended(let s): data += try encoder.encode(Line(a: s)) + Data("\n".utf8)
                case .removed(let seqs) where !seqs.isEmpty:
                    data += try encoder.encode(Line(r: seqs)) + Data("\n".utf8)
                    removalLines += 1
                case .removed: break
                case .cleared: cleared = true; data = Data()
                }
            }
            if cleared {
                // Everything before the clear is gone; what follows it is in `pending`.
                try rewrite(pending)
            } else {
                try append(data)
            }
        }
        if removalLines >= compactAfter && removalLines > pending.count { try rewrite(pending) }
    }

    /// Deletes the recording from this phone: done when the person leaves, and when nothing is left to send.
    public func erase() {
        try? FileManager.default.removeItem(at: directory)
        removalLines = 0
        lastSnapshot = nil
    }

    // MARK: - Reading

    /// What was kept, or nil when there is no recording on this phone.
    public func load() throws -> Loaded? {
        guard let stateData = try? Data(contentsOf: stateURL) else { return nil }
        var snapshot = try JSONDecoder().decode(RecordingSnapshot.self, from: stateData)
        var waiting: [Int: Sample] = [:]
        var maxSeq = -1
        var unreadable = 0
        var removals = 0
        if let data = try? Data(contentsOf: queueURL) {
            let decoder = JSONDecoder()
            for line in data.split(separator: UInt8(ascii: "\n")) where !line.isEmpty {
                guard let l = try? decoder.decode(Line.self, from: Data(line)) else { unreadable += 1; continue }
                if let s = l.a { waiting[s.seq] = s; maxSeq = max(maxSeq, s.seq) }
                if let r = l.r { for seq in r { waiting[seq] = nil; maxSeq = max(maxSeq, seq) }; removals += 1 }
            }
        }
        snapshot.nextSeq = max(snapshot.nextSeq, maxSeq + 1)
        lastSnapshot = snapshot
        removalLines = removals
        return Loaded(snapshot: snapshot, queue: waiting.values.sorted { $0.seq < $1.seq }, unreadableLines: unreadable)
    }

    /// Bytes on disk, for the storage limit shown to the person.
    public var bytesOnDisk: Int {
        [stateURL, queueURL].reduce(0) { total, url in
            total + ((try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int) ?? 0)
        }
    }

    // MARK: -

    private func append(_ data: Data) throws {
        guard !data.isEmpty else { return }
        if !FileManager.default.fileExists(atPath: queueURL.path) {
            try data.write(to: queueURL, options: Self.plainWrite)
            return
        }
        let handle = try FileHandle(forWritingTo: queueURL)
        defer { try? handle.close() }
        try handle.seekToEnd()
        try handle.write(contentsOf: data)
        try handle.synchronize()
    }

    private func rewrite(_ pending: [Sample]) throws {
        var data = Data()
        for s in pending { data += try encoder.encode(Line(a: s)) + Data("\n".utf8) }
        try data.write(to: queueURL, options: Self.atomicWrite)
        removalLines = 0
    }
}
