import Foundation
import Testing

@testable import TVTracker

struct ListsContractTests {
    @Test func lists() throws {
        let screen: ListsResponse = try APIClient.decode(fixture("lists"))
        #expect(screen.lists.map(\.name) == ["With Sam", "Rainy days"])
        #expect(screen.lists.map(\.trackSeparately) == [true, false])
        #expect(screen.lists.map { titleCount($0.itemCount) } == ["2 titles", "3 titles"])
        #expect(screen.lists[1].posterUrls.count == 3)
        #expect(titleCount(1) == "1 title")
    }

    @Test func list() throws {
        let list: ListResponse = try APIClient.decode(fixture("list"))
        #expect(list.count == 3)
        #expect(list.settings == ListSettings(name: "Rainy days", trackSeparately: false))
        // A show and a movie share the number 603.
        #expect(list.itemId(of: TitleKey(kind: .show, id: "603")) == "p3")
        #expect(list.itemId(of: TitleKey(kind: .movie, id: "603")) == "p1")
        #expect(list.itemId(of: TitleKey(kind: .show, id: "604")) == nil)

        let items = list.toWatch + list.watched
        #expect(
            items.map { $0.detail(together: false) } == [
                "Movie · 2019 · Watchlist", "Show · Finished", "Movie · 2019 · Watched",
            ])
        #expect(
            items.map { $0.detail(together: true) } == [
                "2019", "You've seen this", "2019 · You've seen this",
            ])
        #expect(items.map(\.ratingText) == [nil, "★ 7.5", "★ 9"])
    }

    @Test func aTitlesPageSaysWhichListsItIsOn() throws {
        let show: ShowResponse = try APIClient.decode(fixture("show"))
        #expect(show.lists?.map(\.itemId) == ["item-1", nil])
        let movie: MovieResponse = try APIClient.decode(fixture("movie"))
        #expect(movie.lists?.map(\.name) == ["Rainy days"])
    }
}

extension ServerTests {
    @MainActor
    struct ListsTests {
        private let screens: Screens
        private let movie = TitleKey(kind: .movie, id: "603")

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

        private func until(_ done: () -> Bool) async {
            for _ in 0..<100 where !done() { try? await Task.sleep(for: .milliseconds(10)) }
        }

        /// A list with these items on it: "m603" is the movie 603 and "s603" the
        /// show. A "+" after one ticks it.
        private func list(
            _ id: String = "list-1", name: String = "Rainy days", together: Bool = false,
            _ items: String...
        ) -> Data {
            let rows = items.map { item in
                let ticked = item.hasSuffix("+")
                let number = item.dropFirst().filter(\.isNumber)
                return (
                    ticked,
                    #"""
                    {"itemId":"on-\#(id)-\#(item.first!)\#(number)","kind":"\#(item.first == "m" ? "movie" : "show")",
                     "id":"\#(number)","title":"T","status":null,"finished":false,"ticked":\#(ticked),"rating":null}
                    """#
                )
            }
            func part(_ ticked: Bool) -> String {
                rows.filter { $0.0 == ticked }.map(\.1).joined(separator: ",")
            }
            return Data(
                #"""
                {"id":"\#(id)","name":"\#(name)","trackSeparately":\#(together),
                 "toWatch":[\#(part(false))],"watched":[\#(part(true))]}
                """#.utf8)
        }

        /// Answers reads with the fixtures, and "lists/list-1" with `opened`.
        private func serve(
            opened: Data? = nil,
            _ write: @escaping (URLRequest) throws -> (Int, Data) = { _ in (500, Data()) }
        ) throws {
            let opened = opened ?? list("list-1", "m603")
            let lists = try fixture("lists")
            let show = try fixture("show")
            let movie = try fixture("movie")
            let watching = try fixture("watching")
            FakeServer.answer = { request in
                if request.httpMethod != "GET" { return try write(request) }
                let path = request.url!.path()
                if path.hasSuffix("/lists") { return (200, lists) }
                if path.contains("/lists/") { return (200, opened) }
                if path.contains("/movies/") { return (200, movie) }
                return (200, path.hasSuffix("/watching") ? watching : show)
            }
        }

        private func body(_ request: URLRequest?) throws -> [String: AnyHashable] {
            // URLSession hands a protocol the body as a stream.
            var data = request?.httpBody ?? Data()
            if data.isEmpty, let stream = request?.httpBodyStream {
                stream.open()
                var buffer = [UInt8](repeating: 0, count: 1024)
                while case let count = stream.read(&buffer, maxLength: 1024), count > 0 {
                    data.append(contentsOf: buffer.prefix(count))
                }
            }
            return try #require(
                try JSONSerialization.jsonObject(with: data) as? [String: AnyHashable])
        }

        // MARK: Putting titles on

        @Test func addingShowsAtOnceAndThenEverywhere() async throws {
            let after = list("list-1", name: "Renamed", "m603", "s100")
            let show = TitleKey(kind: .show, id: "100")
            try serve(opened: list("list-1", "m603")) { _ in
                Thread.sleep(forTimeInterval: 0.2)
                return (200, after)
            }
            await screens.show("100").load()
            screens.show("100").update { $0.lists = [ListMembership(listId: "list-1", name: "Old", itemId: nil)] }
            await screens.movie("603").load()
            FakeServer.requests = []

            let adding = Task { await screens.setListed(show, on: "list-1", itemId: nil) }
            try await Task.sleep(for: .milliseconds(50))
            #expect(screens.isListed(show, on: "list-1", itemId: nil))
            #expect(!screens.isListed(show, on: "list-2", itemId: nil))
            #expect(!screens.isListed(TitleKey(kind: .movie, id: "100"), on: "list-1", itemId: nil))
            #expect(await screens.setListed(show, on: "list-1", itemId: nil) == false)
            #expect(await adding.value)

            #expect(asked == ["POST lists/list-1/items"])
            #expect(try body(FakeServer.requests.first) == ["kind": "show", "id": "100"])
            #expect(screens.listing.isEmpty)
            #expect(screens.list("list-1").screen?.count == 2)
            #expect(
                screens.show("100").screen?.lists
                    == [ListMembership(listId: "list-1", name: "Renamed", itemId: "on-list-1-s100")])
            // The movie was on it already; its item is what the list says.
            #expect(screens.movie("603").screen?.lists?.map(\.itemId) == ["on-list-1-m603"])
        }

        @Test func removingGoesByTheItem() async throws {
            let after = list("list-1")
            try serve { _ in (200, after) }
            await screens.movie("603").load()
            FakeServer.requests = []
            #expect(await screens.setListed(movie, on: "list-1", itemId: "item-1"))
            #expect(asked == ["DELETE lists/list-1/items/item-1"])
            #expect(screens.movie("603").screen?.lists?.map(\.itemId) == [nil])
        }

        @Test func aFailedAddSaysWhyAndLooksAgain() async throws {
            try serve { _ in throw URLError(.networkConnectionLost) }
            await screens.movie("603").load()
            await screens.lists.load()
            await screens.list("list-1").load()
            FakeServer.requests = []

            #expect(await screens.setListed(movie, on: "list-1", itemId: nil) == false)
            #expect(screens.refusal == Refusal(message: APIError.offline.message))
            #expect(screens.listing.isEmpty)
            let again = ["GET lists", "GET lists/list-1", "GET movies/603"]
            await until { again.allSatisfy(asked.contains) }
            #expect(again.allSatisfy(asked.contains))
        }

        /// Several can be on their way at once, and answers can cross: the first
        /// to arrive may have been written last.
        @Test func twoAddsAtOnceBothStay() async throws {
            let one = list("list-1", "m1")
            let two = list("list-1", "m1", "m2")
            try serve(opened: two) { _ in (200, one) }
            async let first = screens.setListed(TitleKey(kind: .movie, id: "1"), on: "list-1", itemId: nil)
            async let second = screens.setListed(TitleKey(kind: .movie, id: "2"), on: "list-1", itemId: nil)
            #expect(await [first, second] == [true, true])
            #expect(asked.filter { $0.hasPrefix("POST") }.count == 2)
            #expect(screens.list("list-1").screen?.count == 2)
        }

        // MARK: Ticks

        @Test func aTickShowsAtOnceAndMovesTheTitle() async throws {
            let after = list("list-1", together: true, "m603+")
            try serve(opened: list("list-1", together: true, "m603")) { _ in
                Thread.sleep(forTimeInterval: 0.2)
                return (200, after)
            }
            await screens.list("list-1").load()
            let item = try #require(screens.list("list-1").screen?.toWatch.first)
            FakeServer.requests = []

            let ticking = Task { await screens.tick(item, on: "list-1") }
            try await Task.sleep(for: .milliseconds(50))
            #expect(screens.isTicked(item))
            await screens.tick(item, on: "list-1")
            await ticking.value

            let ticked = try #require(screens.list("list-1").screen?.watched.first)
            #expect(screens.ticking.isEmpty && screens.isTicked(ticked))
            #expect(asked == ["PUT lists/list-1/items/on-list-1-m603/ticked"])

            FakeServer.requests = []
            await screens.tick(ticked, on: "list-1")
            #expect(asked == ["DELETE lists/list-1/items/on-list-1-m603/ticked"])
        }

        @Test func aFailedTickGoesBack() async throws {
            try serve(opened: list("list-1", together: true, "m603")) { _ in
                throw URLError(.notConnectedToInternet)
            }
            await screens.list("list-1").load()
            let item = try #require(screens.list("list-1").screen?.toWatch.first)
            await screens.tick(item, on: "list-1")
            #expect(!screens.isTicked(item))
            #expect(screens.refusal == Refusal(message: APIError.offline.message))
        }

        // MARK: The lists themselves

        @Test func aNewListComesFirstEverywhere() async throws {
            let made = list("new", name: "Later", together: true)
            try serve { _ in (200, made) }
            await screens.movie("603").load()
            await screens.lists.load()
            FakeServer.requests = []

            let settings = ListSettings(name: "Later", trackSeparately: true)
            #expect(await screens.createList(settings) == "new")
            let sent = try body(FakeServer.requests.first)
            #expect(sent["name"] as? String == "Later")
            #expect(sent["trackSeparately"] as? Bool == true)
            #expect(asked.first == "POST lists")
            #expect(screens.lists.screen?.lists.map(\.id) == ["new", "together", "personal"])
            #expect(screens.movie("603").screen?.lists?.map(\.listId) == ["new", "list-1"])
            // It opens without asking for it.
            #expect(screens.list("new").screen?.name == "Later")
            // For the posters.
            await until { asked.contains("GET lists") }
            #expect(asked.contains("GET lists"))
        }

        @Test func aNewListFromATitleGetsIt() async throws {
            let made = list("new", name: "Later")
            let filled = list("new", name: "Later", "m603")
            try serve { request in
                (200, request.url!.path().hasSuffix("/items") ? filled : made)
            }
            await screens.movie("603").load()
            #expect(await screens.createList(ListSettings(name: "Later"), adding: movie) == "new")
            #expect(screens.refusal == nil)
            #expect(screens.movie("603").screen?.lists?.first?.itemId == "on-new-m603")
        }

        @Test func aNewListWhoseTitleFailedSaysBoth() async throws {
            let made = list("new", name: "Later")
            try serve { request in
                if request.url!.path().hasSuffix("/items") { throw URLError(.notConnectedToInternet) }
                return (200, made)
            }
            #expect(await screens.createList(ListSettings(name: "Later"), adding: movie) == "new")
            #expect(
                screens.refusal?.message
                    == "The list was created, but this wasn't added to it: \(APIError.offline.message)")
        }

        @Test func aListThatCouldNotBeMadeSaysWhyInTheServersWords() async throws {
            try serve { _ in
                (400, Data(#"{"error":{"code":"invalid","message":"Enter a name for the list."}}"#.utf8))
            }
            #expect(await screens.createList(ListSettings(name: " ")) == nil)
            #expect(screens.refusal?.message == "Enter a name for the list.")
        }

        @Test func renamingShowsEverywhere() async throws {
            let after = list("personal", name: "Sunny days", together: true, "m603")
            try serve { _ in (200, after) }
            await screens.lists.load()
            let posters = screens.lists.screen?.lists[1].posterUrls
            FakeServer.requests = []

            let settings = ListSettings(name: "Sunny days", trackSeparately: true)
            #expect(await screens.updateList("personal", settings))
            #expect(asked.first == "PUT lists/personal")
            let changed = try #require(screens.lists.screen?.lists[1])
            #expect(changed.name == "Sunny days" && changed.trackSeparately)
            #expect(changed.itemCount == 1)
            // Until the server sends the new ones.
            #expect(changed.posterUrls == posters)
        }

        @Test func deletingTakesItOffEveryScreen() async throws {
            try serve { _ in (200, Data(#"{"lists":[]}"#.utf8)) }
            await screens.movie("603").load()
            await screens.lists.load()
            FakeServer.requests = []

            #expect(await screens.deleteList("list-1"))
            #expect(asked == ["DELETE lists/list-1"])
            #expect(screens.lists.screen?.lists.isEmpty == true)
            #expect(screens.movie("603").screen?.lists == [])
        }

        // MARK: Changes made elsewhere

        /// A personal list shows the account's own status.
        @Test func aChangedTitleUpdatesTheOpenedListsItIsOn() async throws {
            let movie = try fixture("movie")
            let marked = Data(#"{"episodeId":"e","watched":true,"showId":"100","show":null}"#.utf8)
            try serve(opened: list("list-1", "m603", "s100")) { request in
                (200, request.url!.path().contains("/episodes/") ? marked : movie)
            }
            await screens.list("list-1").load()

            FakeServer.requests = []
            #expect(await screens.changeMovie("603", .status(.watched)))
            await until { asked.contains("GET lists/list-1") }
            #expect(asked.contains("GET lists/list-1"))

            FakeServer.requests = []
            await screens.mark("e", watched: true)
            await until { asked.contains("GET lists/list-1") }
            #expect(asked.contains("GET lists/list-1"))

            // The show with the movie's number isn't on it.
            FakeServer.requests = []
            _ = await screens.change("603", .status(.stopped))
            await screens.watching.load()
            try await Task.sleep(for: .milliseconds(50))
            #expect(!asked.contains("GET lists/list-1"))
        }
    }
}
