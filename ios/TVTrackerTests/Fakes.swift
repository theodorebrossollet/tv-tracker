import Foundation

@testable import TVTracker

/// Answers every request in place of the network.
final class FakeServer: URLProtocol {
    nonisolated(unsafe) static var answer: (URLRequest) throws -> (Int, Data) = { _ in (500, Data()) }
    nonisolated(unsafe) private static var log: [URLRequest] = []
    private static let lock = NSLock()

    /// Requests can arrive on several threads at once.
    static var requests: [URLRequest] {
        get { lock.withLock { log } }
        set { lock.withLock { log = newValue } }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        Self.lock.withLock { Self.log.append(request) }
        do {
            let (status, data) = try Self.answer(request)
            let response = HTTPURLResponse(
                url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }
}

final class MemoryTokens: TokenStore, @unchecked Sendable {
    var token: String?
    init(_ token: String?) { self.token = token }
    func read() -> String? { token }
    func save(_ token: String) { self.token = token }
    func delete() { token = nil }
}

@MainActor
func fakeSession(tokens: MemoryTokens, cache: ScreenCache) -> Session {
    let configuration = URLSessionConfiguration.api
    configuration.protocolClasses = [FakeServer.self]
    let client = APIClient(
        baseURL: URL(string: "https://example.test")!,
        urlSession: URLSession(configuration: configuration))
    return Session(client: client, tokens: tokens, cache: cache)
}

extension URLRequest {
    /// URLSession hands a protocol the body as a stream.
    var bodyData: Data {
        if let httpBody { return httpBody }
        guard let stream = httpBodyStream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 {
            data.append(contentsOf: buffer.prefix(count))
        }
        return data
    }
}
