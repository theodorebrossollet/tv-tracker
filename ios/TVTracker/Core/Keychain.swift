import Foundation
import Security

/// The session token, on this phone only. Readable once the phone has been
/// unlocked since it started, so a notification's "Mark watched" can use it
/// while the phone is locked.
struct Keychain: TokenStore {
    struct Failure: Error {
        let status: OSStatus
    }

    private var item: [CFString: Any] {
        [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: "TV Tracker",
            kSecAttrAccount: "session",
        ]
    }

    func read() -> String? {
        var query = item
        query[kSecReturnData] = true
        var result: CFTypeRef?
        guard
            SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
            let data = result as? Data
        else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func save(_ token: String) throws {
        delete()
        var attributes = item
        attributes[kSecValueData] = Data(token.utf8)
        attributes[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(attributes as CFDictionary, nil)
        guard status == errSecSuccess else { throw Failure(status: status) }
    }

    func delete() {
        SecItemDelete(item as CFDictionary)
    }
}
