import Foundation
import Observation

/// Where the session token is kept: the Keychain, or memory in tests.
protocol TokenStore: Sendable {
    func read() -> String?
    func save(_ token: String) throws
    func delete()
}

/// Who is signed in. Every request that needs an account goes through here, so
/// a session the server has ended is noticed in one place.
@MainActor
@Observable
final class Session {
    private(set) var token: String?
    /// Why the sign-in screen is showing, when it wasn't asked for.
    private(set) var notice: String?

    @ObservationIgnored let cache: ScreenCache
    @ObservationIgnored private let client: APIClient
    @ObservationIgnored private let tokens: any TokenStore

    init(client: APIClient, tokens: any TokenStore, cache: ScreenCache) {
        self.client = client
        self.tokens = tokens
        self.cache = cache
        token = tokens.read()
    }

    /// The website this app belongs to.
    var site: URL { client.baseURL }

    func signIn(nickname: String, password: String) async throws {
        let response = try await client.login(nickname: nickname, password: password)
        cache.clear()
        try tokens.save(response.token)
        notice = nil
        token = response.token
    }

    /// Leaves this phone at once. Telling the server is best effort: with no
    /// connection its session stays until it expires, or until "Sign out
    /// everywhere" on the web.
    func signOut() {
        guard let old = token else { return }
        end(notice: nil)
        Task { [client] in try? await client.logout(token: old) }
    }

    /// Fetches a screen and keeps a copy of it. Another season or country is
    /// something looked at in passing, so with a `query` no copy is kept.
    func load<Screen: Decodable & Sendable>(
        _ path: String, query: URLQueryItem? = nil
    ) async throws -> Screen {
        let (screen, data): (Screen, Data) = try await signedIn { [client] token in
            try await client.get(path, query: query, token: token)
        }
        if query == nil { cache.write(data, for: path) }
        return screen
    }

    /// Changes something, and returns how things stand after it.
    func write<Answer: Decodable & Sendable>(
        _ method: String, _ path: String, query: URLQueryItem? = nil, body: Data? = nil
    ) async throws -> Answer {
        let (answer, _): (Answer, Data) = try await signedIn { [client] token in
            try await client.write(method, path, query: query, body: body, token: token)
        }
        return answer
    }

    private func signedIn<Answer: Decodable & Sendable>(
        _ request: @Sendable (_ token: String) async throws -> Data
    ) async throws -> (Answer, Data) {
        guard let token else { throw CancellationError() }
        do {
            let data = try await request(token)
            let answer: Answer = try APIClient.decode(data)
            // Someone may have signed out, or in as another account, meanwhile.
            guard self.token == token else { throw CancellationError() }
            return (answer, data)
        } catch let error as APIError where error.kind == .signedOut {
            if self.token == token { end(notice: error.message) }
            throw CancellationError()
        }
    }

    private func end(notice: String?) {
        tokens.delete()
        cache.clear()
        self.notice = notice
        token = nil
    }
}
