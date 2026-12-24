import SwiftUI

/// The Marquee tokens the app uses, by the names in `src/app/globals.css`.
/// `tests/ios-theme.test.ts` checks that the two agree.
enum Theme {
    static let background = Color(hex: 0x09090b)
    static let foreground = Color(hex: 0xfafafa)
    static let muted = Color(hex: 0xa1a1aa)
    static let faint = Color(hex: 0x94949f)
    static let surface = Color(hex: 0x1c1c20)
    static let surfaceRaised = Color(hex: 0x2b2b31)
    static let border = Color(hex: 0x2e2e35)
    static let accent = Color(hex: 0xfafafa)
    static let onAccent = Color(hex: 0x09090b)
    static let highlight = Color(hex: 0xf5b971)
    static let danger = Color(hex: 0xf87171)
}

extension Color {
    fileprivate init(hex: UInt32) {
        self.init(
            .sRGB,
            red: Double(hex >> 16 & 0xff) / 255,
            green: Double(hex >> 8 & 0xff) / 255,
            blue: Double(hex & 0xff) / 255
        )
    }
}

/// Inter Tight, for titles only. Everything else is the system font. Both grow
/// with the text size set on the phone.
extension Font {
    static let hero = Font.custom("InterTight-ExtraBold", size: 42, relativeTo: .largeTitle)
    static let screenTitle = Font.custom("InterTight-Bold", size: 30, relativeTo: .largeTitle)
    static let episodeTitle = Font.custom("InterTight-Bold", size: 24, relativeTo: .title)
    static let statNumber = Font.custom("InterTight-Bold", size: 21, relativeTo: .title3)
    static let sectionTitle = Font.custom("InterTight-Bold", size: 19, relativeTo: .title3)
}
