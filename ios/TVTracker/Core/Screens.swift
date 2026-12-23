import Foundation
import Observation

/// Every screen's data for one signed-in account, and the changes made to it.
/// One write can show on several screens, so writes go through here and settle
/// all of them.
@MainActor
@Observable
final class Screens {
    let watching: ScreenStore<WatchingResponse>
    let me: ScreenStore<MeResponse>
    /// Shows opened since launch, so going back to one finds it as it was left.
    @ObservationIgnored private var shows: [String: ScreenStore<ShowResponse>] = [:]

    /// Episodes whose change is on its way, and what each will be. Views draw it
    /// over the store's copy, and it is gone once the server has answered, so a
    /// failed change undoes itself.
    private(set) var marking: [String: Bool] = [:]
    /// Why the last change wasn't saved, until it has been read.
    var refusal: String?
    /// The episode a swipe just marked, while an Undo is on offer.
    private(set) var undoable: String?

    @ObservationIgnored private let session: Session

    init(session: Session) {
        self.session = session
        watching = ScreenStore("watching", session: session)
        me = ScreenStore("me", session: session)
    }

    func show(_ id: String) -> ScreenStore<ShowResponse> {
        if let store = shows[id] { return store }
        let store = ScreenStore<ShowResponse>(Self.path(id), session: session)
        shows[id] = store
        return store
    }

    func isWatched(_ episode: ShowEpisode) -> Bool {
        marking[episode.id] ?? episode.watched
    }

    func forgetUndo(_ episodeId: String) {
        if undoable == episodeId { undoable = nil }
    }

    /// Marks or unmarks an episode. A second change to one still on its way is
    /// ignored.
    func mark(_ episodeId: String, watched: Bool, canUndo: Bool = false) async {
        guard marking[episodeId] == nil else { return }
        marking[episodeId] = watched
        undoable = nil
        var show = shows.values.first { store in
            store.screen?.season?.episodes.contains { $0.id == episodeId } ?? false
        }

        do {
            let answer: EpisodeWatchedResponse = try await session.write(
                watched ? "PUT" : "DELETE", "episodes/\(episodeId)/watched")
            settle(answer)
            show = shows[answer.showId]
            marking[episodeId] = nil
            if canUndo { undoable = episodeId }
        } catch {
            marking[episodeId] = nil
            // Anything else is a sign-out, which has its own screen.
            guard let error = error as? APIError else { return }
            refusal = error.message
        }

        // After a success, for what the answer doesn't carry, such as the order.
        // After a failure, because the change may have been saved and only the
        // answer lost.
        async let watching: Void = watching.load()
        async let page: Void? = show?.load()
        _ = await (watching, page)
    }

    private func settle(_ answer: EpisodeWatchedResponse) {
        watching.update { $0.settle(answer) }
        if let show = shows[answer.showId] {
            show.update { $0.settle(answer) }
        } else {
            session.cache.expire(Self.path(answer.showId))
        }
    }

    private static func path(_ id: String) -> String { "shows/\(id)" }
}

extension WatchingResponse {
    /// Watching something moves its show to the front, and out once everything
    /// that is out is watched. The first show with an episode is the hero.
    mutating func settle(_ answer: EpisodeWatchedResponse) {
        var shows = [hero].compactMap { $0 } + continueWatching
        let index = shows.firstIndex { $0.id == answer.showId }
        if let index { shows.remove(at: index) }
        if let show = answer.show, show.status == .watching, !show.isCaughtUp {
            shows.insert(show, at: answer.watched ? 0 : index ?? 0)
        }

        let first = shows.firstIndex { $0.nextEpisode != nil }
        hero = first.map { shows.remove(at: $0) }
        continueWatching = shows
    }
}

extension ShowResponse {
    mutating func settle(_ answer: EpisodeWatchedResponse) {
        if let index = season?.episodes.firstIndex(where: { $0.id == answer.episodeId }) {
            season?.episodes[index].watched = answer.watched
        }
        if let show = answer.show {
            airedCount = show.airedCount
            watchedCount = show.watchedCount
        }
    }
}
