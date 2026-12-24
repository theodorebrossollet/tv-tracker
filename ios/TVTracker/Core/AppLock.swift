import Foundation
import Observation

/// Asks whoever holds the phone to prove it is theirs: Face ID, or tests.
protocol DeviceOwner: Sendable {
    /// False on a phone with no passcode, which has nothing to ask for.
    func canBeAsked() -> Bool
    func confirm() async -> Bool
}

/// "Open with Face ID". Off until it is turned on, and kept on this phone only.
@MainActor
@Observable
final class AppLock {
    private(set) var isOn: Bool
    private(set) var isLocked: Bool
    /// Why it couldn't be turned on.
    private(set) var problem: String?

    @ObservationIgnored private var isAsking = false
    /// Asked by itself once each time it locks. After a "Cancel" there is a button.
    @ObservationIgnored private var hasAsked = false
    @ObservationIgnored private let owner: any DeviceOwner
    @ObservationIgnored private let defaults: UserDefaults
    private static let key = "opensWithFaceID"

    init(owner: any DeviceOwner, defaults: UserDefaults = .standard) {
        self.owner = owner
        self.defaults = defaults
        let isOn = defaults.bool(forKey: Self.key)
        self.isOn = isOn
        isLocked = isOn
    }

    /// For when the app leaves the screen.
    func lock() {
        guard isOn, !isLocked else { return }
        isLocked = true
        hasAsked = false
    }

    /// For the lock screen coming up.
    func askOnce() async {
        guard !hasAsked else { return }
        await unlock()
    }

    func unlock() async {
        guard isLocked, !isAsking else { return }
        hasAsked = true
        // With the passcode gone from the phone there is nothing left to ask for,
        // and removing it took the passcode.
        guard owner.canBeAsked() else {
            isLocked = false
            return
        }
        isAsking = true
        if await owner.confirm() { isLocked = false }
        isAsking = false
    }

    /// Asks first, so it is never on for a face that doesn't open it.
    func turnOn() async {
        guard !isOn, !isAsking else { return }
        problem = nil
        guard owner.canBeAsked() else {
            problem = "Set up Face ID or a passcode in the iPhone's Settings first."
            return
        }
        isAsking = true
        if await owner.confirm() { keep(true) }
        isAsking = false
    }

    func turnOff() {
        keep(false)
        isLocked = false
        problem = nil
    }

    private func keep(_ on: Bool) {
        isOn = on
        defaults.set(on, forKey: Self.key)
    }
}
