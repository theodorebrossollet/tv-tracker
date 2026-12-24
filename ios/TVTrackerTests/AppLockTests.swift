import Foundation
import Testing

@testable import TVTracker

private final class FakeOwner: DeviceOwner, @unchecked Sendable {
    var hasPasscode = true
    var confirms = true
    var asked = 0

    func canBeAsked() -> Bool { hasPasscode }
    func confirm() async -> Bool {
        asked += 1
        return confirms
    }
}

@MainActor
struct AppLockTests {
    private let owner = FakeOwner()
    private let defaults = UserDefaults(suiteName: UUID().uuidString)!

    private func lock() -> AppLock { AppLock(owner: owner, defaults: defaults) }

    @Test func isOffUntilTurnedOn() async {
        let lock = lock()
        #expect(!lock.isOn && !lock.isLocked)

        lock.lock()
        #expect(!lock.isLocked)
    }

    @Test func turningItOnAsksOnceAndLastsPastTheNextLaunch() async {
        let first = lock()
        await first.turnOn()
        #expect(first.isOn && !first.isLocked)
        #expect(owner.asked == 1)

        let next = lock()
        #expect(next.isOn && next.isLocked)
        await next.askOnce()
        #expect(!next.isLocked)
    }

    @Test func aFaceItDoesNotKnowTurnsNothingOnAndOpensNothing() async {
        let lock = lock()
        owner.confirms = false
        await lock.turnOn()
        #expect(!lock.isOn)

        owner.confirms = true
        await lock.turnOn()
        lock.lock()
        owner.confirms = false
        await lock.unlock()
        #expect(lock.isLocked)
    }

    /// The question itself takes the app off the screen and back, so asking on
    /// every return would never end.
    @Test func asksByItselfOnceEachTimeItLocks() async {
        let lock = lock()
        await lock.turnOn()
        owner.asked = 0
        owner.confirms = false

        lock.lock()
        await lock.askOnce()
        await lock.askOnce()
        #expect(owner.asked == 1)

        owner.confirms = true
        await lock.unlock()
        #expect(!lock.isLocked)

        lock.lock()
        await lock.askOnce()
        #expect(owner.asked == 3)
    }

    @Test func aPhoneWithNoPasscodeCannotTurnItOnAndIsNotShutOut() async {
        let lock = lock()
        owner.hasPasscode = false
        await lock.turnOn()
        #expect(!lock.isOn)
        #expect(lock.problem != nil)

        owner.hasPasscode = true
        await lock.turnOn()
        #expect(lock.problem == nil)
        lock.lock()
        owner.hasPasscode = false
        await lock.unlock()
        #expect(!lock.isLocked)
    }

    @Test func turningItOffOpensAndForgets() async {
        let first = lock()
        await first.turnOn()
        first.lock()

        first.turnOff()
        #expect(!first.isOn && !first.isLocked)
        #expect(!lock().isLocked)
    }
}
