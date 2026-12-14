import Foundation

/// Why a kept recording cannot be read now. Never treated as "no recording": the files are left untouched so a
/// later retry (for example after the phone is unlocked) restores them, or the person discards them explicitly
/// (#224).
public enum JournalError: Error, Equatable, Sendable {
    /// A file exists but could not be read (protected until first unlock, an I/O error, not a regular file).
    case unreadable(file: String)
    /// `state.json` was read but is not a recording snapshot, or the queue exists without it.
    case damagedSnapshot
}

/// The recording kept on disk (P08-M04, D-048), so readings survive the app being ended, the phone restarting or a
/// crash, and a recording can continue with the same sequence numbers.
///
/// Two files in one directory that only this recording uses:
/// - `state.json`: a `RecordingSnapshot`, replaced atomically (write a new file, then rename). It carries the next
///   sequence number and how recording stopped.
/// - `queue.jsonl`: one JSON object per line. The first line is a checkpoint of the counters
///   `{"c":{"recorded","sent","discarded","lost"}}` for everything no longer in the file; then, appended,
///   `{"a":<sample>}` when a sample is recorded and `{"r":[seq,…],"s":sent,"d":discarded}` when samples were sent
///   or dropped. Replaying the lines gives both the samples still waiting **and** the counters, so the counts and
///   the queue always come from the same bytes: a crash between two writes cannot make them disagree (#225). The
///   snapshot's own counters are used only for an older file without a checkpoint line.
///
/// A line cut short by a crash is skipped and counted, never fatal; before anything is appended after it, the file
/// is ended with a newline, so the next record starts on its own line (#223). A failed write leaves the journal
/// "dirty": the next write replaces both files from the current state (snapshot and waiting samples), and only
/// then does the caller's warning clear (#222). When most lines are removals, the file is rewritten the same way.
///
/// Foundation only, so it is tested on Linux. On iOS the files are written with
/// `completeFileProtectionUntilFirstUserAuthentication` (readable while the phone is locked after the first unlock,
/// which background recording needs); the app also excludes the directory from backups. Used only from the
/// `RecordingSession` actor, never from two places at once.
public final class RecordingJournal: @unchecked Sendable {
    public struct Loaded: Equatable, Sendable {
        public var snapshot: RecordingSnapshot
        public var queue: [Sample]
        /// Readings lost on disk: lines that could not be read (a write cut short by a crash), including those
        /// dropped by an earlier rewrite.
        public var unreadableLines: Int
    }

    /// Writes, for injecting failures in tests (a thrown error is a write that did not happen, or a crash there).
    enum Operation: Equatable, Sendable { case snapshot, append, checkpoint, repair }

    public let directory: URL
    /// Rewrite the queue file once this many removal lines have accumulated and they outnumber waiting samples.
    let compactAfter: Int
    private var removalLines = 0
    private var lastSnapshot: RecordingSnapshot?
    /// A write failed: the next `persist` rebuilds both files from the current state.
    private var dirty = false
    /// Unreadable lines already known (from the checkpoint and the last load), carried into the next checkpoint.
    private var lost = 0
    /// Test hook: called before each write.
    var beforeWrite: ((Operation) throws -> Void)?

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

    struct Counters: Codable, Equatable {
        var recorded: Int
        var sent: Int
        var discarded: Int
        var lost: Int
    }

    private struct Line: Codable {
        var a: Sample?
        var r: [Int]?
        var s: Int?
        var d: Int?
        var c: Counters?
    }

    /// True while a failed write has not yet been repaired by a later one.
    public var needsRepair: Bool { dirty }

    // MARK: - Writing

    /// Records the queue changes and, if it changed, the snapshot. Call after every change to the engine. On a
    /// failure the journal is marked dirty and the next call rewrites everything from `snapshot` and `pending`.
    public func persist(_ changes: [QueueChange], snapshot: RecordingSnapshot, pending: [Sample]) throws {
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            // The snapshot first: it carries the next seq, so a crash before the queue is written can never make a
            // later recording reuse a number (replaying the lines also recovers the highest seq seen).
            if dirty || snapshot != lastSnapshot {
                try beforeWrite?(.snapshot)
                try encoder.encode(snapshot).write(to: stateURL, options: Self.atomicWrite)
                lastSnapshot = snapshot
            }
            let cleared = changes.contains { if case .cleared = $0 { true } else { false } }
            if dirty || cleared || !FileManager.default.fileExists(atPath: queueURL.path) {
                // Everything before a clear is gone; what is waiting now is in `pending`.
                try checkpoint(snapshot, pending: pending)
            } else if !changes.isEmpty {
                var data = Data()
                var removals = 0
                for change in changes {
                    switch change {
                    case .appended(let s): data += try encoder.encode(Line(a: s)) + Data("\n".utf8)
                    case .removed(let seqs, let sent, let discarded) where !seqs.isEmpty:
                        data += try encoder.encode(Line(r: seqs, s: sent, d: discarded)) + Data("\n".utf8)
                        removals += 1
                    case .removed, .cleared: break
                    }
                }
                try append(data)
                removalLines += removals
            }
            if removalLines >= compactAfter && removalLines > pending.count { try checkpoint(snapshot, pending: pending) }
            dirty = false
        } catch {
            dirty = true
            lastSnapshot = nil
            throw error
        }
    }

    /// Deletes the recording from this phone: done when the person leaves, and when nothing is left to send.
    public func erase() {
        try? FileManager.default.removeItem(at: directory)
        removalLines = 0
        lastSnapshot = nil
        dirty = false
        lost = 0
    }

    // MARK: - Reading

    /// What was kept, or nil when there is genuinely no recording on this phone (no snapshot and no queue file).
    /// Throws `JournalError` when the files exist but cannot be read or make no sense: the caller must then keep
    /// them and not record or upload until a retry succeeds or the person discards them (#224).
    public func load() throws -> Loaded? {
        let fm = FileManager.default
        guard fm.fileExists(atPath: stateURL.path) else {
            if fm.fileExists(atPath: queueURL.path) { throw JournalError.damagedSnapshot }
            return nil
        }
        let stateData: Data
        do { stateData = try Data(contentsOf: stateURL) } catch { throw JournalError.unreadable(file: "state.json") }
        guard var snapshot = try? JSONDecoder().decode(RecordingSnapshot.self, from: stateData) else {
            throw JournalError.damagedSnapshot
        }
        var queueData = Data()
        if fm.fileExists(atPath: queueURL.path) {
            do { queueData = try Data(contentsOf: queueURL) } catch { throw JournalError.unreadable(file: "queue.jsonl") }
        }

        var waiting: [Int: Sample] = [:]
        var appended = Set<Int>()
        var maxSeq = -1
        var unreadable = 0
        var removals = 0
        var base: Counters?
        var counts = Counters(recorded: 0, sent: 0, discarded: 0, lost: 0)
        let decoder = JSONDecoder()
        for line in queueData.split(separator: UInt8(ascii: "\n")) where !line.isEmpty {
            guard let l = try? decoder.decode(Line.self, from: Data(line)) else { unreadable += 1; continue }
            if let c = l.c, base == nil { base = c; continue }
            if let s = l.a {
                if appended.insert(s.seq).inserted { counts.recorded += 1 }
                waiting[s.seq] = s
                maxSeq = max(maxSeq, s.seq)
            }
            if let r = l.r {
                let present = r.filter { waiting[$0] != nil }
                for seq in r { waiting[seq] = nil; maxSeq = max(maxSeq, seq) }
                let discarded = min(max(0, l.d ?? 0), present.count)
                counts.discarded += discarded
                counts.sent += present.count - discarded
                removals += 1
            }
        }
        // A last line without its newline: end it now, so the next append starts a new line (#223). If that
        // fails, `append` tries again first.
        if let last = queueData.last, last != UInt8(ascii: "\n") { try? repairTail() }

        snapshot.nextSeq = max(snapshot.nextSeq, maxSeq + 1)
        if let base {
            snapshot.recorded = base.recorded + counts.recorded
            snapshot.sent = base.sent + counts.sent
            snapshot.discarded = base.discarded + counts.discarded
            lost = base.lost + unreadable
        } else {
            lost = unreadable
        }
        lastSnapshot = nil // the next persist writes the snapshot with the rebuilt counters
        removalLines = removals
        dirty = base == nil && !queueData.isEmpty // an older file without a checkpoint: rewrite it on the next persist
        return Loaded(snapshot: snapshot, queue: waiting.values.sorted { $0.seq < $1.seq }, unreadableLines: lost)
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
        try beforeWrite?(.append)
        let handle = try FileHandle(forUpdating: queueURL)
        defer { try? handle.close() }
        let end = try handle.seekToEnd()
        var out = data
        if end > 0 {
            try handle.seek(toOffset: end - 1)
            if handle.readData(ofLength: 1) != Data("\n".utf8) {
                try beforeWrite?(.repair)
                out = Data("\n".utf8) + data // a torn last line: end it first (#223)
            }
            try handle.seekToEnd()
        }
        try handle.write(contentsOf: out)
        try handle.synchronize()
    }

    /// Ends an unterminated last line with a newline. A complete record that only lacked its newline stays valid;
    /// a fragment stays one unreadable (counted) line. Idempotent: an interrupted repair is simply done again.
    private func repairTail() throws {
        try beforeWrite?(.repair)
        let handle = try FileHandle(forUpdating: queueURL)
        defer { try? handle.close() }
        let end = try handle.seekToEnd()
        guard end > 0 else { return }
        try handle.seek(toOffset: end - 1)
        guard handle.readData(ofLength: 1) != Data("\n".utf8) else { return }
        try handle.seekToEnd()
        try handle.write(contentsOf: Data("\n".utf8))
        try handle.synchronize()
    }

    /// Replaces the queue file with a checkpoint of the counters and the waiting samples, atomically.
    private func checkpoint(_ snapshot: RecordingSnapshot, pending: [Sample]) throws {
        try beforeWrite?(.checkpoint)
        let base = Counters(recorded: snapshot.recorded - pending.count, sent: snapshot.sent,
                            discarded: snapshot.discarded, lost: lost)
        var data = try encoder.encode(Line(c: base)) + Data("\n".utf8)
        for s in pending { data += try encoder.encode(Line(a: s)) + Data("\n".utf8) }
        try data.write(to: queueURL, options: Self.atomicWrite)
        removalLines = 0
    }
}
