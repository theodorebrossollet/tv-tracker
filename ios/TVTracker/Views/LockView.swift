import LocalAuthentication
import SwiftUI

/// Face ID, or the phone's passcode when that doesn't work.
struct PhoneOwner: DeviceOwner {
    func canBeAsked() -> Bool {
        LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
    }

    func confirm() async -> Bool {
        let context = LAContext()
        let confirmed = try? await context.evaluatePolicy(
            .deviceOwnerAuthentication, localizedReason: "Open TV Tracker")
        return confirmed ?? false
    }
}

/// In the app's place until its owner has been recognised.
struct LockView: View {
    let lock: AppLock
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        VStack(spacing: 24) {
            Image(systemName: "lock.fill")
                .font(.largeTitle)
                .foregroundStyle(Theme.muted)
                .accessibilityHidden(true)
            Text("TV Tracker is locked")
                .font(.sectionTitle)
                .accessibilityAddTraits(.isHeader)
            PillButton(text: "Unlock", isMain: true) { Task { await lock.unlock() } }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background)
        .onChange(of: scenePhase, initial: true) {
            guard scenePhase == .active else { return }
            Task { await lock.askOnce() }
        }
    }
}
