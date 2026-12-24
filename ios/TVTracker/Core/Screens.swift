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

    init(_ method: String, _ path: String, settings: some Encodable) {
        self.method = method
        self.path = path
        body = try? JSONEncoder().encode(settings)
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
    let lists: ScreenStore<ListsResponse>
    let settingsOptions: ScreenStore<SettingsOptionsResponse>
    let notifications: ScreenStore<NotificationSettingsResponse>
    let search: TitleSearch
    let deck: Deck
    /// Shows opened since launch, so going back to one finds it as it was left.
    @ObservationIgnored private var shows: [String: ScreenStore<ShowResponse>] = [:]
    @ObservationIgnored private var watchOptions: [String: ScreenStore<WatchOptionsResponse>] = [:]
    @ObservationIgnored private var abouts: [String: ScreenStore<ShowAboutResponse>] = [:]
    @ObservationIgnored private var movies: [String: ScreenStore<MovieResponse>] = [:]
    @ObservationIgnored private var movieExtras: [String: ScreenStore<MovieExtrasResponse>] = [:]
    @ObservationIgnored private var openedLists: [String: ScreenStore<ListResponse>] = [:]
    @ObservationIgnored private var cardDetails: [TitleKey: ScreenStore<CardDetailsResponse>] = [:]

    /// Episodes whose change is on its way, and what each will be. Views draw it
    /// over the store's copy, and it is gone once the server has answered, so a
    /// failed change undoes itself.
    private(set) var marking: [String: Bool] = [:]
    /// The same for the other changes, by show.
    private(set) var changing: [String: ShowChange] = [:]
    /// And by movie: TMDB numbers the two apart, so they can share an id.
    private(set) var changingMovies: [String: MovieChange] = [:]
    /// Titles being put on a list (true) or taken off it.
    private(set) var listing: [ListSpot: Bool] = [:]
    /// Ticks on their way, by list item, and what each will be.
    private(set) var ticking: [String: Bool] = [:]
    /// The Discover card whose choice is on its way.
    private(set) var choosing: TitleKey?
    /// The country on its way to being saved; "" is none.
    private(set) var savingCountry: String?
    /// The streaming services as last picked, until that is saved.
    private(set) var savingServices: [Int]?
    /// The notification settings as last changed, the same way.
    private(set) var savingNotifications: NotificationSettingsResponse?
    /// What came of the last test notification.
    private(set) var testAnswer: String?
    private(set) var isTesting = false
    /// Why the last change wasn't saved, until it has been read.
    var refusal: Refusal? {
        // Each change clears it first, so one that fails is felt once, however
        // often it is reworded.
        didSet { if oldValue == nil, refusal != nil { feeling.feel(.refusal) } }
    }
    private(set) var feeling = Feeling()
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
        lists = ScreenStore("lists", session: session)
        settingsOptions = ScreenStore("settings/options", session: session)
        notifications = ScreenStore("settings/notifications", session: session)
        search = TitleSearch(session: session)
        deck = Deck(session: session)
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

    func list(_ id: String) -> ScreenStore<ListResponse> {
        if let store = openedLists[id] { return store }
        let store = ScreenStore<ListResponse>("lists/\(id)", session: session)
        openedLists[id] = store
        return store
    }

    /// A Discover card's runtime and services.
    func details(of card: DeckCard) -> ScreenStore<CardDetailsResponse> {
        if let store = cardDetails[card.key] { return store }
        let store = ScreenStore<CardDetailsResponse>(
            "discover/\(card.kind.rawValue)/\(card.id)", session: session)
        cardDetails[card.key] = store
        return store
    }

    /// A search of its own, for adding to a list.
    func newSearch() -> TitleSearch { TitleSearch(session: session) }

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

    /// Whether a title is on a list, or is about to be. `itemId` is what it has
    /// there now.
    func isListed(_ title: TitleKey, on listId: String, itemId: String?) -> Bool {
        listing[ListSpot(listId: listId, title: title)] ?? (itemId != nil)
    }

    func isTicked(_ item: ListItem) -> Bool { ticking[item.itemId] ?? item.ticked }

    func forgetUndo(_ episodeId: String) {
        if undoable == episodeId { undoable = nil }
    }

    /// Marks or unmarks an episode. A second change to one still on its way is
    /// ignored. Says whether it was saved.
    @discardableResult
    func mark(_ episodeId: String, watched: Bool, canUndo: Bool = false) async -> Bool {
        guard marking[episodeId] == nil else { return true }
        marking[episodeId] = watched
        feeling.feel(.tick)
        undoable = nil
        refusal = nil
        var show = shows.values.first { store in
            store.screen?.season?.episodes.contains { $0.id == episodeId } ?? false
        }

        var saved = false
        do {
            let answer: EpisodeWatchedResponse = try await session.write(
                watched ? "PUT" : "DELETE", "episodes/\(episodeId)/watched")
            saved = true
            settle(answer)
            show = shows[answer.showId]
            outdateLists(holding: TitleKey(kind: .show, id: answer.showId))
            marking[episodeId] = nil
            if canUndo { undoable = episodeId }
        } catch {
            marking[episodeId] = nil
            // Anything else is a sign-out, which has its own screen.
            guard let error = error as? APIError else { return false }
            refusal = Refusal(message: error.message)
            Task { await search.askAgain() }
        }
        deck.outdate()
        me.expire()

        // After a success, for what the answer doesn't carry, such as the order.
        // After a failure, because the change may have been saved and only the
        // answer lost.
        outdate(libraryShows)
        async let watching: Void = watching.load()
        async let page: Void? = show?.load()
        _ = await (watching, page)
        return saved
    }

    /// Changes a show from its page, and says whether it was saved. A second
    /// change to a show with one still on its way is ignored.
    func change(_ showId: String, _ change: ShowChange) async -> Bool {
        guard changing[showId] == nil else { return false }
        changing[showId] = change
        if change.isFelt { feeling.feel(.tick) }
        defer { changing[showId] = nil }

        let page = show(showId)
        // Starting over goes back to the first season; the rest stay put.
        page.stay(on: change == .startOver ? nil : page.screen?.season.map { .season($0.seasonNumber) })
        let saved = await save(
            change.request(showId: showId), to: page, of: TitleKey(kind: .show, id: showId),
            in: libraryShows)
        if saved { settle(.show, showId, status: page.screen?.status?.rawValue) }
        return saved
    }

    /// The same for a movie.
    func changeMovie(_ movieId: String, _ change: MovieChange) async -> Bool {
        guard changingMovies[movieId] == nil else { return false }
        changingMovies[movieId] = change
        if change.isFelt { feeling.feel(.tick) }
        defer { changingMovies[movieId] = nil }

        let page = movie(movieId)
        let saved = await save(
            change.request(movieId: movieId), to: page, of: TitleKey(kind: .movie, id: movieId),
            in: libraryMovies)
        if saved { settle(.movie, movieId, status: page.screen?.status?.rawValue) }
        return saved
    }

    private func save<Page, Library>(
        _ request: ChangeRequest, to page: ScreenStore<Page>, of title: TitleKey,
        in library: ScreenStore<Library>
    ) async -> Bool {
        let saved = await save(request, to: page)
        reloadOthers(showing: title, library)
        if !saved { Task { await search.askAgain() } }
        return saved
    }

    private func save<Page>(_ request: ChangeRequest, to page: ScreenStore<Page>) async -> Bool {
        refusal = nil
        do {
            try await send(request, to: page)
            return true
        } catch {
            refuse(error)
            // It may have been saved and only the answer lost.
            outdate(page)
            return false
        }
    }

    /// Says why a change wasn't saved. Anything but an `APIError` is a sign-out,
    /// which has its own screen.
    private func refuse(_ error: any Error) {
        if let error = error as? APIError { refusal = Refusal(message: error.message) }
    }

    // MARK: Lists

    /// Puts a title on a list or, given the `itemId` it has there, takes it off.
    /// A second change to the same one while it is on its way is ignored.
    func setListed(_ title: TitleKey, on listId: String, itemId: String?) async -> Bool {
        let spot = ListSpot(listId: listId, title: title)
        guard listing[spot] == nil else { return false }
        listing[spot] = itemId == nil
        defer { listing[spot] = nil }

        let items = "lists/\(listId)/items"
        let request =
            itemId.map { ChangeRequest("DELETE", "\(items)/\($0)") }
            ?? ChangeRequest("POST", items, body: ["kind": title.kind.rawValue, "id": title.id])
        let page = list(listId)
        guard await save(request, to: page) else {
            outdate(lists)
            outdatePage(of: title)
            return false
        }
        if let list = page.screen { settle(list) }
        return true
    }

    /// Ticks a title off a "together" list, or unticks it. Nothing else shows it.
    func tick(_ item: ListItem, on listId: String) async {
        guard ticking[item.itemId] == nil else { return }
        ticking[item.itemId] = !item.ticked
        feeling.feel(.tick)
        defer { ticking[item.itemId] = nil }
        _ = await save(
            ChangeRequest(
                item.ticked ? "DELETE" : "PUT", "lists/\(listId)/items/\(item.itemId)/ticked"),
            to: list(listId))
    }

    func updateList(_ id: String, _ settings: ListSettings) async -> Bool {
        let page = list(id)
        guard await save(ChangeRequest("PUT", "lists/\(id)", settings: settings), to: page) else {
            outdate(lists)
            return false
        }
        if let list = page.screen { settle(list) }
        return true
    }

    /// Makes a list, with `title` on it when there is one, and returns its id.
    func createList(_ settings: ListSettings, adding title: TitleKey? = nil) async -> String? {
        refusal = nil
        let request = ChangeRequest("POST", "lists", settings: settings)
        do {
            let list: ListResponse = try await session.write(
                request.method, request.path, body: request.body)
            self.list(list.id).replace(with: list)
            settle(list)
            if let title, await !setListed(title, on: list.id, itemId: nil), let refusal {
                self.refusal = Refusal(
                    message: "The list was created, but this wasn't added to it: \(refusal.message)")
            }
            return list.id
        } catch {
            refuse(error)
            outdate(lists)
            if let title { outdatePage(of: title) }
            return nil
        }
    }

    func deleteList(_ id: String) async -> Bool {
        guard await save(ChangeRequest("DELETE", "lists/\(id)"), to: lists) else { return false }
        list(id).update { _ in }
        updateMemberships { _, lists in lists.removeAll { $0.listId == id } }
        return true
    }

    /// Puts a changed list into the screens that name it.
    private func settle(_ list: ListResponse) {
        lists.update { $0.settle(list) }
        outdate(lists)
        updateMemberships { title, lists in lists.settle(list, for: title) }
        // A title on a list isn't suggested.
        deck.outdate()
    }

    /// Changes the lists offered on every title's page opened so far.
    private func updateMemberships(_ change: (TitleKey, inout [ListMembership]) -> Void) {
        for (id, page) in shows {
            guard let old = page.screen?.lists else { continue }
            var new = old
            change(TitleKey(kind: .show, id: id), &new)
            if new != old { page.update { $0.lists = new } }
        }
        for (id, page) in movies {
            guard let old = page.screen?.lists else { continue }
            var new = old
            change(TitleKey(kind: .movie, id: id), &new)
            if new != old { page.update { $0.lists = new } }
        }
    }

    private func outdatePage(of title: TitleKey) {
        switch title.kind {
        case .show: if let page = shows[title.id] { outdate(page) }
        case .movie: if let page = movies[title.id] { outdate(page) }
        case .other: break
        }
    }

    /// A list shows its titles' status and rating.
    private func outdateLists(holding title: TitleKey) {
        for list in openedLists.values where list.screen?.itemId(of: title) != nil { outdate(list) }
    }

    // MARK: Discover

    /// Acts on a card, and says whether the deck moved on. A second choice while
    /// one is on its way is ignored.
    func choose(_ choice: DeckChoice, _ card: DeckCard) async -> Bool {
        guard choosing == nil else { return false }
        choosing = card.key
        feeling.feel(.choice)
        defer { choosing = nil }

        // An own title is on the watchlist already, and stays there: yes is for
        // tonight, no is for another day.
        let isOwn = card.because == nil
        switch choice {
        case .yes where isOwn:
            deck.tonight = card
            return false
        case .no where isOwn: break
        case .no: guard await dismiss(card) else { return false }
        case .yes where card.kind == .movie:
            guard await changeMovie(card.id, .status(.watchlist)) else { return false }
        case .yes: guard await change(card.id, .status(.watchlist)) else { return false }
        case .watched: guard await changeMovie(card.id, .status(.watched)) else { return false }
        }
        deck.pass(card)
        Task { await deck.topUp() }
        return true
    }

    private func dismiss(_ card: DeckCard) async -> Bool {
        refusal = nil
        do {
            let _: DismissedResponse = try await session.write(
                "PUT", "discover/\(card.kind.rawValue)/\(card.id)/dismissed")
            deck.outdate()
            return true
        } catch {
            refuse(error)
            return false
        }
    }

    // MARK: Settings

    /// As many as the server takes (`MAX_PROVIDERS`).
    static let serviceLimit = 30

    /// The account's country, as it is or is about to be. Nil for none.
    var country: String? {
        guard let savingCountry else { return me.screen?.settings.country }
        return savingCountry.isEmpty ? nil : savingCountry
    }

    /// The services it has, the same way.
    var serviceIds: [Int] { savingServices ?? me.screen?.settings.providerIds ?? [] }

    /// Sets the country streaming is looked up in; nil for none. A second choice
    /// while one is on its way is ignored.
    func setCountry(_ code: String?) async {
        guard savingCountry == nil, code != country else { return }
        savingCountry = code ?? ""
        await saveSetting("country", ["country": code ?? ""])
        savingCountry = nil
        // Services are listed by country, and films come out on different days.
        outdate(settingsOptions)
        outdate(watching)
        outdateStreaming()
    }

    /// Adds or removes a streaming service. Several can be picked quickly: the
    /// server is sent the whole list, one request at a time, until it has the last.
    func setService(_ id: Int, _ has: Bool) async {
        guard me.screen != nil, serviceIds.contains(id) != has else { return }
        guard !has || serviceIds.count < Self.serviceLimit else {
            refusal = Refusal(message: "You can pick up to \(Self.serviceLimit) services.")
            return
        }
        let isSending = savingServices != nil
        savingServices = has ? serviceIds + [id] : serviceIds.filter { $0 != id }
        if isSending { return }

        var sent: [Int]?
        while let wanted = savingServices, wanted != sent {
            sent = wanted
            guard await saveSetting("services", ["providerIds": wanted]) else { break }
        }
        savingServices = nil
        outdateStreaming()
    }

    /// The notification settings, as they are or are about to be.
    var notificationSettings: NotificationSettingsResponse? {
        savingNotifications ?? notifications.screen
    }

    /// Changes them. As with services, several switches can be flipped quickly.
    func setNotifications(_ change: (inout NotificationSettingsResponse) -> Void) async {
        guard let old = notificationSettings else { return }
        var new = old
        change(&new)
        guard new != old else { return }
        let isSending = savingNotifications != nil
        savingNotifications = new
        if isSending { return }

        refusal = nil
        var sent: NotificationSettingsResponse?
        while let wanted = savingNotifications, wanted != sent {
            sent = wanted
            let request = ChangeRequest(
                "PUT", "settings/notifications", settings: NotificationChoices(wanted))
            guard await save(request, to: notifications) else { break }
        }
        savingNotifications = nil
    }

    /// Has the server send a notification now, and keeps what it said.
    func testNotifications() async {
        guard !isTesting else { return }
        isTesting = true
        testAnswer = nil
        defer { isTesting = false }
        do {
            let _: TestNotificationResponse = try await session.write("POST", "devices/test")
            testAnswer = "Sent. It should arrive in a few seconds."
        } catch let error as APIError {
            testAnswer = error.message
        } catch {}
    }

    @discardableResult
    private func saveSetting(_ name: String, _ body: [String: some Encodable]) async -> Bool {
        refusal = nil
        let request = ChangeRequest("PUT", "settings/\(name)", body: body)
        do {
            let settings: SettingsResponse = try await session.write(
                request.method, request.path, body: request.body)
            me.update { $0.settings = settings }
            return true
        } catch {
            refuse(error)
            // It may have been saved and only the answer lost.
            outdate(me)
            return false
        }
    }

    /// Where to watch depends on the country and the services.
    private func outdateStreaming() {
        for store in watchOptions.values { store.expire() }
        for store in movieExtras.values { store.expire() }
        for store in cardDetails.values { store.expire() }
        deck.outdate()
    }

    // MARK: Sending

    /// Has the server check TMDB for new episodes. It has a task of its own for
    /// the reason `ScreenStore.load` does.
    func refresh(_ showId: String) async {
        let page = show(showId)
        await Task {
            do {
                try await send(ChangeRequest("POST", "\(Self.path(showId))/refresh"), to: page)
                reloadOthers(showing: TitleKey(kind: .show, id: showId), libraryShows)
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
    private func send<Page>(_ request: ChangeRequest, to page: ScreenStore<Page>) async throws {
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
    }

    /// For a change whose answer doesn't say what it did to those screens.
    private func reloadOthers<Library>(showing title: TitleKey, _ library: ScreenStore<Library>) {
        watching.update { _ in }
        Task { await watching.load() }
        me.expire()
        outdate(library)
        outdateLists(holding: title)
        deck.outdate()
    }

    /// Fetches a screen again if it has been opened, so going back to it shows
    /// the change. Otherwise it is fetched when it is.
    private func outdate<Screen>(_ store: ScreenStore<Screen>) {
        store.update { _ in }
        if store.screen != nil { Task { await store.load() } }
    }

    /// A title's status, for the screens that keep their own copy of it.
    private func settle(_ kind: TitleKind, _ id: String, status: String?) {
        search.settle(kind, id, status: status)
        deck.settle(TitleKey(kind: kind, id: id), status: status)
    }

    private func settle(_ answer: EpisodeWatchedResponse) {
        watching.update { $0.settle(answer) }
        settle(.show, answer.showId, status: answer.show?.status.rawValue)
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
