import Foundation
import Testing

@testable import TVTracker

@MainActor
struct SettingsChoicesTests {
    private func options() throws -> SettingsOptionsResponse {
        try APIClient.decode(
            Data(
                #"""
                {"countries":[{"code":"CI","name":"Côte d'Ivoire"},{"code":"FR","name":"France"}],
                 "services":[{"id":1,"name":"Zed","logoUrl":null},{"id":2,"name":"Beam","logoUrl":null},
                 {"id":3,"name":"Alto","logoUrl":null},{"id":4,"name":"Zoom","logoUrl":null}]}
                """#.utf8))
    }

    @Test func searchingIgnoresCaseAndAccents() throws {
        #expect(try options().countries(matching: "").count == 2)
        #expect(try options().countries(matching: "cote").map(\.code) == ["CI"])
        #expect(try options().services(matching: "z", mine: []).others.map(\.id) == [1, 4])
    }

    @Test func onesOwnServicesComeFirstByName() throws {
        let found = try options().services(matching: "", mine: [1, 3])
        #expect(found.mine.map(\.id) == [3, 1])
        #expect(found.others.map(\.id) == [2, 4])
    }

    @Test func aCountryHasANameWithoutTheServers() throws {
        #expect(SettingsOptionsResponse.name(ofCountry: "FR", in: try options()) == "France")
        #expect(SettingsOptionsResponse.name(ofCountry: "BE", in: nil) == "Belgium")
    }
}

extension ServerTests {
    @MainActor
    struct SettingsTests {
        private let screens: Screens

        init() {
            FakeServer.requests = []
            let cache = ScreenCache(
                folder: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
            screens = Screens(session: fakeSession(tokens: MemoryTokens("old-token"), cache: cache))
        }

        private nonisolated static func settings(_ country: String?, _ services: [Int]) -> Data {
            Data(
                """
                {"notifyEnabled":true,"country":\(country.map { "\"\($0)\"" } ?? "null"),\
                "providerIds":\(services)}
                """.utf8)
        }

        /// Reads give the fixtures; `write` answers a change.
        private func serve(_ write: @escaping (URLRequest) throws -> (Int, Data)) throws {
            let screens = [
                "me": try fixture("me"), "watching": try fixture("watching"),
                "options": try fixture("settings-options"), "watch": try fixture("show-watch"),
            ]
            FakeServer.answer = { request in
                if request.httpMethod != "GET" { return try write(request) }
                guard let screen = screens[request.url!.lastPathComponent] else {
                    return (404, Data())
                }
                return (200, screen)
            }
        }

        private func sent(_ method: String) -> [String] {
            FakeServer.requests.filter { $0.httpMethod == method }.map { $0.url!.path() }
        }

        @Test func aCountryShowsAtOnceThenAsTheServerSavedIt() async throws {
            try serve { _ in (200, Self.settings("BE", [8, 337])) }
            await screens.me.load()
            await screens.settingsOptions.load()
            await screens.watchOptions("100").load()
            FakeServer.requests = []
            let before = screens.settingsOptions.updates

            let change = Task { await screens.setCountry("BE") }
            await Task.yield()
            #expect(screens.country == "BE")
            await change.value

            #expect(sent("PUT") == ["/api/v1/settings/country"])
            #expect(screens.savingCountry == nil)
            #expect(screens.me.screen?.settings.country == "BE")
            // The services on offer are another country's now, and so is where to
            // watch, the next time it is looked at.
            #expect(screens.settingsOptions.updates > before)
            #expect(screens.watchOptions("100").loadedAt == nil)
        }

        @Test func aFailedCountryGoesBackAndSaysWhy() async throws {
            try serve { _ in
                (400, Data(#"{"error":{"code":"invalid","message":"A sentence."}}"#.utf8))
            }
            await screens.me.load()

            await screens.setCountry(nil)

            #expect(screens.country == "FR")
            #expect(screens.refusal == Refusal(message: "A sentence."))
        }

        @Test func theSameCountryIsNotSentAgain() async throws {
            try serve { _ in (500, Data()) }
            await screens.me.load()
            await screens.setCountry("FR")
            #expect(sent("PUT").isEmpty)
        }

        /// The list is sent whole, so two requests at once could save the older.
        @Test func servicesPickedQuicklyAllArrive() async throws {
            try serve { request in
                let body = request.bodyData
                let ids = try JSONDecoder().decode([String: [Int]].self, from: body)["providerIds"]
                return (200, Self.settings("FR", ids ?? []))
            }
            await screens.me.load()
            FakeServer.requests = []

            let first = Task { await screens.setService(11, true) }
            await Task.yield()
            await screens.setService(8, false)
            await screens.setService(12, true)
            #expect(screens.serviceIds == [337, 11, 12])
            await first.value

            #expect(sent("PUT").count == 2)
            #expect(screens.savingServices == nil)
            #expect(screens.me.screen?.settings.providerIds == [337, 11, 12])
        }

        @Test func failedServicesGoBack() async throws {
            try serve { _ in throw URLError(.notConnectedToInternet) }
            await screens.me.load()
            await screens.setService(11, true)
            #expect(screens.serviceIds == [8, 337])
            #expect(screens.refusal?.message == APIError.offline.message)
            #expect(sent("PUT").count == 1)
        }

        @Test func thereIsALimitToServicesAndItIsSaid() async throws {
            let many = Array(1...Screens.serviceLimit)
            try serve { _ in (200, Self.settings("FR", many)) }
            await screens.me.load()
            await screens.setService(11, true)
            FakeServer.requests = []

            await screens.setService(99, true)
            #expect(sent("PUT").isEmpty)
            #expect(screens.refusal?.message == "You can pick up to 30 services.")
            await screens.setService(1, false)
            #expect(sent("PUT").count == 1)
        }

        /// The profile counts what was watched, however soon it is opened.
        @Test func markingAnEpisodeMakesTheProfileOld() async throws {
            let watched = try fixture("episode-watched")
            try serve { _ in (200, watched) }
            await screens.me.load()
            await screens.mark("100-s2e1", watched: true)
            #expect(screens.me.loadedAt == nil)
            #expect(screens.me.screen != nil)
        }
    }
}
