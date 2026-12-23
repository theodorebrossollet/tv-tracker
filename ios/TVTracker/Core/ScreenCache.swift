import Foundation

/// The last good response of each screen, shown on launch while a fresh one
/// loads. It holds one account's data, so signing out deletes it.
struct ScreenCache: Sendable {
    let folder: URL

    static let standard = ScreenCache(
        folder: URL.cachesDirectory.appending(path: "screens", directoryHint: .isDirectory))

    func read(_ path: String) -> (data: Data, savedAt: Date)? {
        let file = file(for: path)
        guard
            let data = try? Data(contentsOf: file),
            let savedAt = try? FileManager.default
                .attributesOfItem(atPath: file.path)[.modificationDate] as? Date
        else { return nil }
        return (data, savedAt)
    }

    /// Losing a copy only costs the next launch its head start.
    func write(_ data: Data, for path: String) {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? data.write(to: file(for: path), options: .atomic)
    }

    /// Keeps the copy for when there is no connection, but as an old one: it is
    /// fetched again as soon as it is shown.
    func expire(_ path: String) {
        try? FileManager.default.setAttributes(
            [.modificationDate: Date(timeIntervalSince1970: 0)],
            ofItemAtPath: file(for: path).path)
    }

    func clear() {
        try? FileManager.default.removeItem(at: folder)
    }

    private func file(for path: String) -> URL {
        let name = path.map { $0.isLetter || $0.isNumber ? String($0) : "-" }.joined()
        return folder.appending(path: "\(name).json")
    }
}
