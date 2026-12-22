import Foundation
import Observation

/// One screen's data: the saved copy first, then the server's.
@MainActor
@Observable
final class ScreenStore<Screen: Decodable & Sendable> {
    private(set) var screen: Screen?
    /// When the server said what `screen` shows.
    private(set) var loadedAt: Date?
    /// Why the last attempt failed; nil once one succeeds.
    private(set) var failure: APIError?

    @ObservationIgnored private let path: String
    @ObservationIgnored private let session: Session
    @ObservationIgnored private var running: Task<Void, Never>?

    init(_ path: String, session: Session) {
        self.path = path
        self.session = session
    }

    /// For coming on screen: does nothing when the data is under a minute old.
    func loadIfOld(now: Date = .now) async {
        if screen == nil { showSavedCopy() }
        if failure == nil, let loadedAt, abs(now.timeIntervalSince(loadedAt)) < 60 { return }
        await load()
    }

    /// Fetches now. A second call while one runs waits for it. The fetch has its
    /// own task because SwiftUI cancels a pull-to-refresh whose view redraws.
    func load() async {
        if let running { return await running.value }
        let task = Task { await fetch() }
        running = task
        await task.value
    }

    private func fetch() async {
        defer { running = nil }
        do {
            screen = try await session.load(path)
            loadedAt = .now
            failure = nil
        } catch let error as APIError {
            failure = error
        } catch {
            // Cancelled, or signed out: nothing to say on this screen.
        }
    }

    private func showSavedCopy() {
        guard
            let saved = session.cache.read(path),
            let screen: Screen = try? APIClient.decode(saved.data)
        else { return }
        self.screen = screen
        loadedAt = saved.savedAt
    }
}
