import Foundation
import Testing

@testable import TVTracker

struct DeckContractTests {
    @Test func deck() throws {
        let screen: DiscoverResponse = try APIClient.decode(fixture("discover"))
        #expect(screen.cards.map(\.key.id) == ["50", "60", "4"])
        #expect(!screen.needsRatings && !screen.recommendationsUnavailable)
        #expect(
            screen.cards.map { $0.detail(runtime: 162) } == [
                "2018 · 2h 42m · Because you rated The Ferry ★ 9",
                "2018 · 2h 42m · Because you rated The Ferry ★ 9",
                "2019 · 2h 42m · On your watchlist",
            ])

        let show = DeckCard(
            kind: .show, id: "1", title: "T", posterUrl: nil, year: nil,
            because: .init(title: "Andor", rating: 9.24))
        #expect(show.detail(runtime: nil) == "Because you rated Andor ★ 9.2")
    }

    @Test func details() throws {
        let details: CardDetailsResponse = try APIClient.decode(fixture("discover-card"))
        #expect(details.runtime == 104)
        #expect(details.services == ["Streamly"])
    }

    @Test func aSwipeHasToGoFarEnoughAndAcross() {
        #expect(DeckChoice(across: 96, down: 0) == .yes)
        #expect(DeckChoice(across: -96, down: 40) == .no)
        #expect(DeckChoice(across: 95, down: 0) == nil)
        #expect(DeckChoice(across: -120, down: 150) == nil)
    }

    @Test func filtersAreAskedForOnlyWhenPicked() {
        #expect(DeckFilters().query.isEmpty)
        let picked = DeckFilters(kind: .show, short: true, shuffle: 2)
        #expect(picked.query.map { "\($0.name)=\($0.value!)" } == ["kind=show", "short=1", "shuffle=2"])
    }
}

extension ServerTests {
    @MainActor
    struct DeckTests {
        private let screens: Screens
        private var deck: Deck { screens.deck }

        init() {
            FakeServer.requests = []
            screens = Screens(
                session: fakeSession(
                    tokens: MemoryTokens("old-token"),
                    cache: ScreenCache(
                        folder: FileManager.default.temporaryDirectory
                            .appending(path: UUID().uuidString))))
        }

        private var asked: [String] {
            FakeServer.requests.map { request in
                "\(request.httpMethod!) \(request.url!.absoluteString.split(separator: "/v1/")[1])"
            }
        }

        /// Without what an earlier test's last change left on its way.
        private var discovered: [String] { asked.filter { $0.contains(" discover") } }

        private var deals: Int { Self.turn }

        private var showing: [String]? {
            deck.cards?.map { "\($0.kind == .movie ? "m" : "s")\($0.id)" }
        }

        private func until(_ done: () -> Bool) async {
            for _ in 0..<100 where !done() { try? await Task.sleep(for: .milliseconds(10)) }
        }

        /// "m50" is the movie 50, "s60" a show, and "m4*" one of the account's own.
        nonisolated private static func dealt(_ cards: [String]) -> Data {
            let rows = cards.map { card in
                let number = card.dropFirst().filter(\.isNumber)
                let because = card.hasSuffix("*") ? "null" : #"{"title":"Andor","rating":9.2}"#
                return #"""
                    {"kind":"\#(card.first == "m" ? "movie" : "show")","id":"\#(number)","title":"T",
                     "posterUrl":null,"year":null,"because":\#(because)}
                    """#
            }
            return Data(
                #"{"cards":[\#(rows.joined(separator: ","))],"needsRatings":false,"recommendationsUnavailable":false}"#
                    .utf8)
        }

        /// How many decks were asked for. The server's thread reads it too.
        nonisolated private static var turn: Int {
            FakeServer.requests.count { $0.url!.path().hasSuffix("/discover") }
        }

        /// Deals each deck in turn, the last one from then on, and answers other
        /// reads with the fixtures.
        private func serve(
            _ decks: [String]...,
            write: @escaping (URLRequest) throws -> (Int, Data) = { _ in
                (200, Data(#"{"kind":"movie","id":"50"}"#.utf8))
            }
        ) throws {
            let show = try fixture("show")
            let movie = try fixture("movie")
            FakeServer.answer = { request in
                if request.httpMethod != "GET" { return try write(request) }
                let path = request.url!.path()
                if path.hasSuffix("/discover") {
                    return (200, Self.dealt(decks[min(Self.turn, decks.count) - 1]))
                }
                return (200, path.contains("/movies/") ? movie : show)
            }
        }

        private func card(_ index: Int = 0) throws -> DeckCard {
            try #require(deck.cards)[index]
        }

        private let many = ["m50", "s60", "m4*", "m51", "m52", "m53", "s61*"]

        // MARK: Choices

        @Test func noHidesASuggestionForGood() async throws {
            try serve(many)
            await deck.loadIfOld()
            #expect(!deck.hasPassed)
            #expect(try await screens.choose(.no, card()))
            #expect(discovered == ["GET discover", "PUT discover/movie/50/dismissed"])
            #expect(showing == ["s60", "m4", "m51", "m52", "m53", "s61"])
            #expect(deck.hasPassed)
            #expect(screens.choosing == nil)
        }

        @Test func yesPutsASuggestionOnTheWatchlist() async throws {
            let movie = try fixture("movie")
            let show = try fixture("show")
            try serve(many) { ($0.url!.path().contains("/movies/") ? (200, movie) : (200, show)) }
            await deck.loadIfOld()
            #expect(try await screens.choose(.yes, card()))
            #expect(try await screens.choose(.yes, card()))
            #expect(asked.contains("PUT movies/50/status"))
            #expect(asked.contains("PUT shows/60/status"))
            #expect(showing?.first == "m4")
        }

        @Test func anOwnTitleIsNeverWritten() async throws {
            try serve(["m4*", "s61*", "m50"])
            await deck.loadIfOld()
            let own = try card()
            #expect(await !screens.choose(.yes, own))
            #expect(deck.tonight?.key == own.key)
            #expect(showing?.first == "m4")

            #expect(await screens.choose(.no, own))
            #expect(showing == ["s61", "m50"])
            #expect(discovered == ["GET discover"])
            #expect(!asked.contains { $0.hasPrefix("PUT") })
        }

        @Test func alreadyWatchedLogsAMovie() async throws {
            let movie = try fixture("movie")
            try serve(["m4*"] + many) { _ in (200, movie) }
            await deck.loadIfOld()
            #expect(try await screens.choose(.watched, card()))
            #expect(asked.contains("PUT movies/4/status"))
            #expect(showing?.contains("m4") == false)
        }

        @Test func aRefusedChoiceKeepsTheCard() async throws {
            try serve(many) { _ in
                (429, Data(#"{"error":{"code":"limited","message":"Too many hidden."}}"#.utf8))
            }
            await deck.loadIfOld()
            for choice in [DeckChoice.no, .yes, .watched] {
                screens.refusal = nil
                #expect(try await !screens.choose(choice, card()))
                #expect(screens.refusal?.message == "Too many hidden.")
            }
            #expect(showing?.first == "m50")
            #expect(!deck.hasPassed)
        }

        @Test func aSecondChoiceWaitsForTheFirst() async throws {
            try serve(many) { _ in
                Thread.sleep(forTimeInterval: 0.2)
                return (200, Data(#"{"kind":"movie","id":"50"}"#.utf8))
            }
            await deck.loadIfOld()
            let (first, second) = (try card(0), try card(1))
            let choosing = Task { await screens.choose(.no, first) }
            await until { screens.choosing != nil }
            #expect(screens.choosing == first.key)
            #expect(await !screens.choose(.no, second))
            #expect(await choosing.value)
            #expect(asked.count { $0.hasPrefix("PUT") } == 1)
        }

        // MARK: Dealing

        @Test func moreAreDealtOnceFewAreLeft() async throws {
            try serve(
                ["m50", "m51", "m52", "m53", "m54", "m55"],
                // The server puts another first, and still sends the one passed.
                ["m70", "m50", "m52", "m53", "m54", "m55", "m71"])
            await deck.loadIfOld()
            #expect(try await screens.choose(.no, card()))
            await deck.topUp()
            #expect(deals == 1)

            #expect(try await screens.choose(.no, card()))
            await until { deals == 2 && !deck.isLoading }
            // The two on screen don't move.
            #expect(showing == ["m52", "m53", "m70", "m54", "m55", "m71"])
        }

        @Test func passingOwnTitlesAsksForNothing() async throws {
            try serve(["m1*", "m2*"])
            await deck.loadIfOld()
            _ = try await screens.choose(.no, card())
            _ = try await screens.choose(.no, card())
            await deck.topUp()
            #expect(deals == 1)
            #expect(deck.cards?.isEmpty == true)
        }

        @Test func aFilterStartsAnotherDeck() async throws {
            try serve(["m50"], ["s60"])
            await deck.loadIfOld()
            deck.pass(try card())
            deck.show(.show)
            #expect(deck.cards == nil)
            #expect(!deck.hasPassed)
            await deck.loadIfOld()
            #expect(asked.last == "GET discover?kind=show")
            #expect(showing == ["s60"])
        }

        @Test func aSlowAnswerToAnotherFilterIsDropped() async throws {
            let (slow, quick) = (Self.dealt(["m50"]), Self.dealt(["s60"]))
            FakeServer.answer = { request in
                if request.url!.query() != nil { return (200, quick) }
                Thread.sleep(forTimeInterval: 0.2)
                return (200, slow)
            }
            deck.show(.show)
            await deck.load()
            deck.show(.any)
            let old = Task { await deck.load() }
            await until { FakeServer.requests.count == 2 }
            deck.show(.show)
            await old.value
            #expect(showing == ["s60"])
        }

        @Test func reshufflingBringsPassedCardsBack() async throws {
            try serve(["m1*", "m2*"])
            await deck.loadIfOld()
            deck.pass(try card())
            #expect(showing == ["m2"])
            deck.reshuffle()
            await deck.loadIfOld()
            #expect(asked.last == "GET discover?shuffle=1")
            #expect(showing == ["m1", "m2"])
        }

        @Test func passedCardsComeBackAfterTwoHours() async throws {
            try serve(["m1*", "m2*"])
            await deck.loadIfOld()
            deck.pass(try card(), now: .now.addingTimeInterval(-60 * 60))
            await deck.loadIfOld()
            #expect(showing == ["m2"])
            deck.pass(try card(), now: .now.addingTimeInterval(-3 * 60 * 60))
            await deck.loadIfOld()
            #expect(showing == ["m1", "m2"])
            #expect(deals == 2)
        }

        @Test func aFailureSaysSoAndCanBeRetried() async throws {
            FakeServer.answer = { _ in throw URLError(.notConnectedToInternet) }
            await deck.loadIfOld()
            #expect(deck.failure?.kind == .offline)
            #expect(deck.cards == nil && !deck.isLoading)
            try serve(["m50"])
            await deck.load()
            #expect(deck.failure == nil)
            #expect(showing == ["m50"])
        }

        // MARK: Changes made elsewhere

        @Test func aTitleTrackedElsewhereLeavesTheDeck() async throws {
            let movie = try fixture("movie")
            try serve(many) { _ in (200, movie) }
            await deck.loadIfOld()
            _ = await screens.changeMovie("52", .status(.watchlist))
            #expect(showing?.contains("m52") == false)
            await deck.loadIfOld()
            #expect(deals == 2)
        }

        @Test func anOwnTitleStaysOnlyWhileOnTheWatchlist() async throws {
            try serve(["m4*", "s4*", "m5*"])
            await deck.loadIfOld()
            deck.settle(TitleKey(kind: .movie, id: "4"), status: "watchlist")
            #expect(showing == ["m4", "s4", "m5"])
            deck.settle(TitleKey(kind: .movie, id: "4"), status: "watched")
            #expect(showing == ["s4", "m5"])
            deck.settle(TitleKey(kind: .show, id: "4"), status: nil)
            #expect(showing == ["m5"])
        }

        @Test func anAnswerFromBeforeAChangeIsAskedForAgain() async throws {
            FakeServer.answer = { _ in
                let first = FakeServer.requests.count == 1
                if first { Thread.sleep(forTimeInterval: 0.2) }
                return (200, Self.dealt([first ? "m50" : "m51"]))
            }
            let loading = Task { await deck.load() }
            await until { !FakeServer.requests.isEmpty }
            deck.outdate()
            await loading.value
            #expect(showing == ["m51"])
            #expect(deals == 2)
        }

        @Test func puttingATitleOnAListDealsAgain() async throws {
            try serve(many) { _ in
                (200, Data(#"{"id":"l","name":"L","trackSeparately":false,"toWatch":[],"watched":[]}"#.utf8))
            }
            await deck.loadIfOld()
            await deck.loadIfOld()
            #expect(deals == 1)
            _ = await screens.setListed(TitleKey(kind: .movie, id: "52"), on: "l", itemId: nil)
            await deck.loadIfOld()
            #expect(deals == 2)
        }
    }
}
