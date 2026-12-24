import Foundation
import Testing

@testable import TVTracker

struct DragTests {
    @Test func aDragIsFeltWhenLettingGoWouldDecide() {
        #expect(DeckChoice.isReached(from: nil, to: .yes))
        #expect(DeckChoice.isReached(from: .no, to: .yes))
        #expect(!DeckChoice.isReached(from: .yes, to: nil))
        #expect(!DeckChoice.isReached(from: .yes, to: .yes))
    }
}

extension ServerTests {
    @MainActor
    struct FeelingTests {
        private let screens: Screens
        private let refused = (
            403, Data(#"{"error":{"code":"not_allowed","message":"No."}}"#.utf8)
        )

        init() {
            FakeServer.requests = []
            screens = Screens(
                session: fakeSession(
                    tokens: MemoryTokens("old-token"),
                    cache: ScreenCache(
                        folder: FileManager.default.temporaryDirectory
                            .appending(path: UUID().uuidString))))
        }

        private func serve(_ write: @escaping (URLRequest) -> (Int, Data)) throws {
            let watching = try fixture("watching")
            let show = try fixture("show")
            let movie = try fixture("movie")
            FakeServer.answer = { request in
                if request.httpMethod != "GET" { return write(request) }
                let path = request.url!.path()
                if path.contains("/movies/") { return (200, movie) }
                return (200, path.hasSuffix("/watching") ? watching : show)
            }
        }

        /// What `act` makes felt, and how many times anything is.
        private func felt(_ act: () async -> Void) async -> [Feeling.Kind] {
            let before = screens.feeling.count
            await act()
            return Array(repeating: screens.feeling.kind, count: screens.feeling.count - before)
        }

        private func card(_ kind: String, own: Bool = false) throws -> DeckCard {
            let because = own ? "null" : #"{"title":"Andor","rating":9}"#
            return try APIClient.decode(
                Data(
                    #"{"kind":"\#(kind)","id":"603","title":"T","posterUrl":null,"year":null,"because":\#(because)}"#
                        .utf8))
        }

        @Test func aMarkIsFeltOnceAndWithTheTap() async throws {
            let done = try fixture("episode-watched")
            try serve { _ in
                Thread.sleep(forTimeInterval: 0.3)
                return (200, done)
            }
            let first = Task { await screens.mark("100-s2e2", watched: true) }
            try await Task.sleep(for: .milliseconds(100))
            #expect(screens.marking.count == 1)
            #expect(screens.feeling.count == 1)
            // One that is ignored isn't felt.
            await screens.mark("100-s2e2", watched: true)
            await first.value
            #expect(screens.feeling.count == 1)
            #expect(screens.feeling.kind == .tick)
        }

        @Test func onlyMarksAndRatingsAreFeltOnATitlesPage() async throws {
            let show = try fixture("show")
            let movie = try fixture("movie")
            try serve { (200, $0.url!.path().contains("/movies/") ? movie : show) }

            for change in [ShowChange.rating(episodeId: "e", 9), .season(2, watched: true)] {
                #expect(await felt { _ = await screens.change("100", change) } == [.tick])
            }
            for change in [ShowChange.status(.paused), .untrack, .startOver] {
                #expect(await felt { _ = await screens.change("100", change) } == [])
            }
            #expect(await felt { _ = await screens.changeMovie("603", .rating(4)) } == [.tick])
            for change in [MovieChange.status(.watched), .untrack, .watchAgain] {
                #expect(await felt { _ = await screens.changeMovie("603", change) } == [])
            }
        }

        @Test func aListTickIsFelt() async throws {
            let list = Data(
                #"""
                {"id":"l","name":"L","trackSeparately":true,"toWatch":[{"itemId":"i","kind":"movie",
                 "id":"603","title":"T","status":null,"finished":false,"ticked":false,"rating":null}],
                 "watched":[]}
                """#.utf8)
            try serve { _ in (200, list) }
            let item = try #require((try APIClient.decode(list) as ListResponse).toWatch.first)
            #expect(await felt { await screens.tick(item, on: "l") } == [.tick])
        }

        /// Also when it is a movie's status that is written underneath.
        @Test func aChoiceIsFeltOnce() async throws {
            let movie = try fixture("movie")
            try serve { request in
                let isDismissal = request.url!.path().hasSuffix("/dismissed")
                return (200, isDismissal ? Data(#"{"kind":"movie","id":"603"}"#.utf8) : movie)
            }
            let suggested = try card("movie")
            let own = try card("movie", own: true)
            for choice in [DeckChoice.no, .yes, .watched] {
                #expect(await felt { _ = await screens.choose(choice, suggested) } == [.choice])
            }
            #expect(await felt { _ = await screens.choose(.yes, own) } == [.choice])
        }

        @Test func eachRefusalIsFelt() async throws {
            try serve { _ in refused }
            for _ in 0..<2 {
                #expect(await felt { _ = await screens.change("100", .status(.paused)) } == [.refusal])
            }
            // Reading it isn't.
            #expect(await felt { screens.refusal = nil } == [])
            #expect(await felt { await screens.refresh("100") } == [.refusal])
        }

        /// The list was made and the title wasn't added: said once, felt once.
        @Test func aRewordedRefusalIsFeltOnce() async throws {
            let made = Data(
                #"{"id":"l","name":"L","trackSeparately":false,"toWatch":[],"watched":[]}"#.utf8)
            try serve { $0.url!.path().hasSuffix("/items") ? refused : (200, made) }
            let movie = TitleKey(kind: .movie, id: "603")
            let felt = await felt {
                _ = await screens.createList(ListSettings(name: "L"), adding: movie)
            }
            #expect(felt == [.refusal])
        }

        @Test func loadingIsNeverFelt() async throws {
            FakeServer.answer = { _ in throw URLError(.notConnectedToInternet) }
            await screens.watching.load()
            await screens.deck.load()
            #expect(screens.feeling == Feeling())
        }
    }
}
