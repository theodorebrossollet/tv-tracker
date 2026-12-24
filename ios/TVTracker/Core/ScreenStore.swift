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

    /// What to ask for: another season or country, when one was picked.
    @ObservationIgnored private(set) var query: URLQueryItem?
    @ObservationIgnored private let path: String
    /// What it asks for until something is picked; nil for the server's own
    /// choice. Anything else is looked at in passing, so no copy of it is kept.
    @ObservationIgnored private let home: URLQueryItem?
    @ObservationIgnored private let session: Session
    @ObservationIgnored private var running: Task<Void, Never>?
    /// Counts changes, so an answer asked for before one can be told apart.
    @ObservationIgnored private(set) var updates = 0

    init(_ path: String, query: URLQueryItem? = nil, session: Session) {
        self.path = path
        home = query
        self.query = query
        self.session = session
    }

    /// For coming on screen: does nothing when the data is under a minute old.
    func loadIfOld(now: Date = .now) async {
        if screen == nil { showSavedCopy() }
        if failure == nil, let loadedAt, abs(now.timeIntervalSince(loadedAt)) < 60 { return }
        await load()
    }

    /// What its saved copy is called: two stores can share a path.
    private var copy: String { [path, home?.value].compactMap { $0 }.joined(separator: "/") }

    /// Fetches now. A second call while one runs waits for it. The fetch has its
    /// own task because SwiftUI cancels a pull-to-refresh whose view redraws.
    func load() async {
        if let running { return await running.value }
        let task = Task { await fetch() }
        running = task
        await task.value
    }

    /// Fetches another season or country, dropping an answer on its way for the
    /// last one.
    func ask(for query: URLQueryItem?) async {
        self.query = query
        updates += 1
        await load()
    }

    /// Stays on what is showing: the server's own choice moves to the next season
    /// once this one is watched.
    func stay(on query: URLQueryItem?) {
        self.query = query
    }

    /// Back to the server's own choice, the next time it comes on screen.
    func forgetQuery() {
        guard query != home else { return }
        query = home
        updates += 1
        loadedAt = nil
    }

    /// What it shows has changed on the server: asks again the next time it comes
    /// on screen, however soon that is.
    func expire() {
        updates += 1
        loadedAt = nil
        session.cache.expire(copy)
    }

    /// Puts what a write returned into the screen. An answer already on its way
    /// may predate the write, so it is dropped and asked for again. The saved
    /// copy predates it too.
    func update(_ change: (inout Screen) -> Void) {
        updates += 1
        session.cache.expire(copy)
        if var screen {
            change(&screen)
            self.screen = screen
        }
    }

    /// The same, for a write that returns the whole screen.
    func replace(with screen: Screen) {
        update { _ in }
        self.screen = screen
        loadedAt = .now
        failure = nil
    }

    private func fetch() async {
        defer { running = nil }
        while true {
            let asked = updates
            do {
                let answer: Screen = try await session.load(
                    path, query: [query].compactMap { $0 }, copy: query == home ? copy : nil)
                if asked != updates { continue }
                screen = answer
                loadedAt = .now
                failure = nil
            } catch let error as APIError {
                // Whoever changed or picked something since is waiting for this load
                // too, and theirs hasn't been tried.
                if asked != updates { continue }
                failure = error
            } catch {
                // Cancelled, or signed out: nothing to say on this screen.
            }
            return
        }
    }

    private func showSavedCopy() {
        guard
            let saved = session.cache.read(copy),
            let screen: Screen = try? APIClient.decode(saved.data)
        else { return }
        self.screen = screen
        loadedAt = saved.savedAt
    }
}
