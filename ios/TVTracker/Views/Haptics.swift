import SwiftUI

extension View {
    /// Lets the hand feel what is done on a screen and in the sheets it opens.
    func feelsChanges(_ screens: Screens) -> some View {
        modifier(FeelsChanges(screens: screens))
    }
}

/// The tabs keep their screens, so several are there at once. Only the one on
/// show answers, or one act would be felt more than once.
private struct FeelsChanges: ViewModifier {
    let screens: Screens
    @State private var isShowing = false

    func body(content: Content) -> some View {
        content
            .sensoryFeedback(trigger: screens.feeling) { _, feeling in
                guard isShowing else { return nil }
                return switch feeling.kind {
                case .tick: .impact(weight: .light)
                case .choice: .impact(weight: .medium)
                case .refusal: .error
                }
            }
            .onAppear { isShowing = true }
            .onDisappear { isShowing = false }
    }
}
