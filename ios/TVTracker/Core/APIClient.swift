import Foundation

/// Why a request failed, in words for the screen.
struct APIError: Error, Equatable {
    enum Kind: Equatable {
        /// The session is over. Only ever the server's own `signed_out`.
        case signedOut
        case offline
        /// The server is ahead of its database, for a few minutes.
        case updating
        case other
    }

    let kind: Kind
    let message: String

    static let offline = APIError(kind: .offline, message: "Check your connection and try again.")
    static let unreachable = APIError(
        kind: .other, message: "TV Tracker didn't answer. Try again in a moment.")
    static let unreadable = APIError(
        kind: .other, message: "This version of the app couldn't read the answer.")
}

struct APIClient: Sendable {
    let baseURL: URL
    let urlSession: URLSession

    init(baseURL: URL, urlSession: URLSession = URLSession(configuration: .api)) {
        self.baseURL = baseURL
        self.urlSession = urlSession
    }

    func login(nickname: String, password: String) async throws -> LoginResponse {
        let body = try JSONEncoder().encode(["nickname": nickname, "password": password])
        return try Self.decode(await send("POST", "auth/login", body: body))
    }

    func logout(token: String) async throws {
        _ = try await send("POST", "auth/logout", token: token)
    }

    func get(_ path: String, query: [URLQueryItem] = [], token: String) async throws -> Data {
        try await send("GET", path, query: query, token: token)
    }

    func write(
        _ method: String, _ path: String, query: [URLQueryItem] = [], body: Data? = nil,
        token: String
    ) async throws -> Data {
        try await send(method, path, query: query, token: token, body: body)
    }

    static func decode<Response: Decodable>(_ data: Data) throws -> Response {
        do {
            return try JSONDecoder.api.decode(Response.self, from: data)
        } catch {
            throw APIError.unreadable
        }
    }

    private func send(
        _ method: String, _ path: String, query: [URLQueryItem] = [], token: String? = nil,
        body: Data? = nil
    ) async throws -> Data {
        var url = baseURL.appending(path: "api/v1/\(path)")
        if !query.isEmpty { url.append(queryItems: query) }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpBody = body
        if body != nil {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if let token {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await urlSession.data(for: request)
        } catch let error as URLError {
            switch error.code {
            case .cancelled: throw CancellationError()
            case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed:
                throw APIError.offline
            default: throw APIError.unreachable
            }
        }

        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else { throw Self.error(from: data) }
        return data
    }

    /// A refusal that isn't the API's own (a host's error page, say) must not end
    /// the session, whatever its status.
    private static func error(from data: Data) -> APIError {
        guard let detail = try? JSONDecoder.api.decode(ErrorResponse.self, from: data).error else {
            return .unreachable
        }
        let kind: APIError.Kind =
            switch detail.code {
            case "signed_out": .signedOut
            case "updating": .updating
            default: .other
            }
        return APIError(kind: kind, message: detail.message)
    }
}

extension URLSessionConfiguration {
    /// No cookies and no response cache: a response is one account's data, and
    /// `ScreenCache` is the only copy kept.
    static var api: URLSessionConfiguration {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        // As long as the server may take, for a show it has to fetch from TMDB.
        configuration.timeoutIntervalForRequest = 60
        return configuration
    }
}
