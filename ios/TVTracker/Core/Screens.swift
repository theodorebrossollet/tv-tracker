import Foundation
import Observation

/// What a change asks of the server.
struct ChangeRequest {
    let method: String
    let path: String
    var body: Data?

    init(_ method: String, _ path: String, body: [String: some Encodable] = [String: Int]()) {
        self.method = method
        self.path = path
        self.body = body.isEmpty ? nil : try? JSONEncoder().encode(body)
    }
}

/// Something changed from a show's page. The server answers each with the whole
/// page as it now is.
enum ShowChange: Equatable, Sendable {
    case status(TrackStatus)
    case untrack
    case startOver
    /// Every episode of the season that is out.
    case season(Int, watched: Bool)
    /// Nil clears it.
    case rating(episodeId: String, Int?)

    func request(showId: String) -> ChangeRequest {
        let show = "shows/\(showId)"
        return switch self {
        case .status(let status):
            ChangeRequest("PUT", "\(show)/status", body: ["status": status.rawValue])
        case .untrack:
            ChangeRequest("DELETE", "\(show)/status")
        case .startOver:
            ChangeRequest("POST", "\(show)/start-over")
        case .season(let number, let watched):
            ChangeRequest(watched ? "PUT" : "DELETE", "\(show)/seasons/\(number)/watched")
        case .rating(let episodeId, let rating?):
            ChangeRequest("PUT", "episodes/\(episodeId)/rating", body: ["rating": rating])
        case .rating(let episodeId, nil):
            ChangeRequest("DELETE", "episodes/\(episodeId)/rating")
        }
    }
}

/// The same for a movie.
enum MovieChange: Equatable, Sendable {
    case status(MovieStatus)
    case untrack
    /// Nil clears it.
    case rating(Int?)
    /// Keeps the last watch as a past one, and logs one for now.
    case watchAgain

    func request(movieId: String) -> ChangeRequest {
        let movie = "movies/\(movieId)"
        return switch self {
        case .status(let status):
            ChangeRequest("PUT", "\(movie)/status", body: ["status": status.rawValue])
        case .untrack:
            ChangeRequest("DELETE", "\(movie)/status")
        case .rating(let rating?):
            ChangeRequest("PUT", "\(movie)/rating", body: ["rating": rating])
        case .rating(nil):
            ChangeRequest("DELETE", "\(movie)/rating")
        case .watchAgain:
            ChangeRequest("POST", "\(movie)/watch-again")
        }
    }
}

/// Why something asked for didn't happen.
struct Refusal: Equatable {
    var title = "Couldn't save"
    let message: String
}

/// Every screen's data for one signed-in account, and the changes made to it.
/// One write can show on several screens, so writes go through here and settle
/// all of them.
@MainActor
@Observable
final class Screens {
    let watching: ScreenStore<WatchingResponse>
    let me: ScreenStore<MeResponse>
    let libraryShows: ScreenStore<LibraryShowsResponse>
    let libraryMovies: ScreenStore<LibraryMoviesResponse>
    let search: TitleSearch
    /// Shows opened since launch, so going back to one finds it as it was left.
    @ObservationIgnored private var shows: [String: ScreenStore<ShowResponse>] = [:]
    @ObservationIgnored private var watchOptions: [String: ScreenStore<WatchOptionsResponse>] = [:]
    @ObservationIgnored private var abouts: [String: ScreenStore<ShowAboutResponse>] = [:]
    @ObservationIgnored private var movies: [String: ScreenStore<MovieResponse>] = [:]
    @ObservationIgnored private var movieExtras: [String: ScreenStore<MovieExtrasResponse>] = [:]

    /// Episodes whose change is on its way, and what each will be. Views draw it
    /// over the store's copy, and it is gone once the server has answered, so a
    /// failed change undoes itself.
    private(set) var marking: [String: Bool] = [:]
    /// The same for the other changes, by show.
    private(set) var changing: [String: ShowChange] = [:]
    /// And by movie: TMDB numbers the two apart, so they can share an id.
    private(set) var changingMovies: [String: MovieChange] = [:]
    /// Why the last change wasn't saved, until it has been read.
    var refusal: Refusal?
    /// A sheet covers the alert that says `refusal`, so it says it itself.
    var sheetIsOpen = false
    /// The episode a swipe just marked, while an Undo is on offer.
    private(set) var undoable: String?

    @ObservationIgnored private let session: Session

    init(session: Session) {
        self.session = session
        watching = ScreenStore("watching", session: session)
        me = ScreenStore("me", session: session)
        libraryShows = ScreenStore("library", query: .type("shows"), session: session)
        libraryMovies = ScreenStore("library", query: .type("movies"), session: session)
        search = TitleSearch(session: session)
    }

    var site: URL { session.site }

    func show(_ id: String) -> ScreenStore<ShowResponse> {
        if let store = shows[id] { return store }
        let store = ScreenStore<ShowResponse>(Self.path(id), session: session)
        shows[id] = store
        return store
    }

    /// Where to watch a show. Ask once the show itself is here.
    func watchOptions(_ id: String) -> ScreenStore<WatchOptionsResponse> {
        if let store = watchOptions[id] { return store }
        let store = ScreenStore<WatchOptionsResponse>("\(Self.path(id))/watch", session: session)
        watchOptions[id] = store
        return store
    }

    /// A show's trailers. Ask once the show itself is here.
    func about(_ id: String) -> ScreenStore<ShowAboutResponse> {
        if let store = abouts[id] { return store }
        let store = ScreenStore<ShowAboutResponse>("\(Self.path(id))/about", session: session)
        abouts[id] = store
        return store
    }

    func movie(_ id: String) -> ScreenStore<MovieResponse> {
        if let store = movies[id] { return store }
        let store = ScreenStore<MovieResponse>("movies/\(id)", session: session)
        movies[id] = store
        return store
    }

    /// A movie's details, trailer and where to watch it.
    func movieExtras(_ id: String) -> ScreenStore<MovieExtrasResponse> {
        if let store = movieExtras[id] { return store }
        let store = ScreenStore<MovieExtrasResponse>("movies/\(id)/extras", session: session)
        movieExtras[id] = store
        return store
    }

    func isWatched(_ episode: ShowEpisode, of showId: String) -> Bool {
        if let marked = marking[episode.id] { return marked }
        if case .season(episode.seasonNumber, let watched) = changing[showId], episode.aired {
            return watched
        }
        return episode.watched
    }

    func rating(_ episode: ShowEpisode, of showId: String) -> Int? {
        if case .rating(episode.id, let rating) = changing[showId] { return rating }
        return isWatched(episode, of: showId) ? episode.rating : nil
    }

    /// The status a search result has, or is about to have.
    func status(of result: SearchResult) -> String? {
        switch result.kind {
        case .show:
            switch changing[result.id] {
            case .status(let status): status.rawValue
            case .untrack: nil
            default: result.status
            }
        case .movie:
            switch changingMovies[result.id] {
            case .status(let status): status.rawValue
            case .untrack: nil
            default: result.status
            }
        case .other: result.status
        }
    }

    func isChanging(_ result: SearchResult) -> Bool {
        result.kind == .movie ? changingMovies[result.id] != nil : changing[result.id] != nil
    }

    /// Puts a search result on the watchlist, or takes it off again.
    func setWatchlist(_ result: SearchResult, _ listed: Bool) async {
        search.offerWayBack(result)
        switch result.kind {
        case .show: _ = await change(result.id, listed ? .status(.watchlist) : .untrack)
        case .movie: _ = await changeMovie(result.id, listed ? .status(.watchlist) : .untrack)
        case .other: break
        }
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
        refusal = nil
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
            refusal = Refusal(message: error.message)
            Task { await search.askAgain() }
        }

        // After a success, for what the answer doesn't carry, such as the order.
        // After a failure, because the change may have been saved and only the
        // answer lost.
        outdate(libraryShows)
        async let watching: Void = watching.load()
        async let page: Void? = show?.load()
        _ = await (watching, page)
    }

    /// Changes a show from its page, and says whether it was saved. A second
    /// change to a show with one still on its way is ignored.
    func change(_ showId: String, _ change: ShowChange) async -> Bool {
        guard changing[showId] == nil else { return false }
        changing[showId] = change
        defer { changing[showId] = nil }

        let page = show(showId)
        // Starting over goes back to the first season; the rest stay put.
        page.stay(on: change == .startOver ? nil : page.screen?.season.map { .season($0.seasonNumber) })
        let saved = await save(change.request(showId: showId), to: page, in: libraryShows)
        if saved { search.settle(.show, showId, status: page.screen?.status?.rawValue) }
        return saved
    }

    /// The same for a movie.
    func changeMovie(_ movieId: String, _ change: MovieChange) async -> Bool {
        guard changingMovies[movieId] == nil else { return false }
        changingMovies[movieId] = change
        defer { changingMovies[movieId] = nil }

        let page = movie(movieId)
        let saved = await save(change.request(movieId: movieId), to: page, in: libraryMovies)
        if saved { search.settle(.movie, movieId, status: page.screen?.status?.rawValue) }
        return saved
    }

    private func save<Page, Library>(
        _ request: ChangeRequest, to page: ScreenStore<Page>, in library: ScreenStore<Library>
    ) async -> Bool {
        refusal = nil
        do {
            try await send(request, to: page, in: library)
            return true
        } catch {
            guard let error = error as? APIError else { return false }
            refusal = Refusal(message: error.message)
            // It may have been saved and only the answer lost.
            outdate(page)
            reloadLists(library)
            Task { await search.askAgain() }
            return false
        }
    }

    /// Has the server check TMDB for new episodes. It has a task of its own for
    /// the reason `ScreenStore.load` does.
    func refresh(_ showId: String) async {
        let page = show(showId)
        await Task {
            do {
                try await send(
                    ChangeRequest("POST", "\(Self.path(showId))/refresh"), to: page, in: libraryShows)
            } catch let error as APIError {
                // The page itself may still be had, and says so when it isn't.
                await page.load()
                if page.failure == nil {
                    refusal = Refusal(title: "Couldn't refresh", message: error.message)
                }
            } catch {}
        }.value
    }

    /// Sends a change whose answer is the whole page.
    private func send<Page, Library>(
        _ request: ChangeRequest, to page: ScreenStore<Page>, in library: ScreenStore<Library>
    ) async throws {
        let asked = page.updates
        let answer: Page = try await session.write(
            request.method, request.path, query: [page.query].compactMap { $0 },
            body: request.body)
        // With another change since, this answer may predate it.
        if page.updates == asked {
            page.replace(with: answer)
        } else {
            page.update { _ in }
            await page.load()
        }
        reloadLists(library)
    }

    /// For a change whose answer doesn't say what it did to those screens.
    private func reloadLists<Library>(_ library: ScreenStore<Library>) {
        watching.update { _ in }
        Task { await watching.load() }
        outdate(library)
    }

    /// Fetches a screen again if it has been opened, so going back to it shows
    /// the change. Otherwise it is fetched when it is.
    private func outdate<Screen>(_ store: ScreenStore<Screen>) {
        store.update { _ in }
        if store.screen != nil { Task { await store.load() } }
    }

    private func settle(_ answer: EpisodeWatchedResponse) {
        watching.update { $0.settle(answer) }
        search.settle(.show, answer.showId, status: answer.show?.status.rawValue)
        if let show = shows[answer.showId] {
            show.update { $0.settle(answer) }
        } else {
            session.cache.expire(Self.path(answer.showId))
        }
    }

    private static func path(_ id: String) -> String { "shows/\(id)" }
}

extension URLQueryItem {
    static func season(_ number: Int) -> URLQueryItem {
        URLQueryItem(name: "season", value: String(number))
    }

    static func type(_ name: String) -> URLQueryItem {
        URLQueryItem(name: "type", value: name)
    }

    static func country(_ code: String) -> URLQueryItem {
        URLQueryItem(name: "country", value: code)
    }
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
            // A rating goes with the mark.
            if !answer.watched { season?.episodes[index].rating = nil }
        }
        if let season, let index = seasons.firstIndex(where: { $0.id == season.seasonNumber }) {
            seasons[index].watchedCount = season.episodes.count { $0.aired && $0.watched }
        }
        if let show = answer.show {
            airedCount = show.airedCount
            watchedCount = show.watchedCount
        }
    }
}

extension MovieResponse {
    /// As it will be once a change on its way has arrived.
    func with(_ change: MovieChange?) -> MovieResponse {
        var movie = self
        switch change {
        case .status(let status):
            movie.status = status
            movie.watchedAt = status == .watched ? .now : nil
            movie.rating = nil
        case .untrack:
            movie.status = nil
            movie.watchedAt = nil
            movie.rating = nil
        case .rating(let rating):
            movie.rating = rating
        case .watchAgain, nil:
            break
        }
        return movie
    }
}
