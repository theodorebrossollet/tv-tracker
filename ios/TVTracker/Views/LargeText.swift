import SwiftUI

// What gives way at the accessibility text sizes, and when more contrast is asked
// for. At the usual settings none of it changes anything.

/// Side by side, or one above the other at the accessibility text sizes.
struct StackedWhenLarge<Content: View>: View {
    var alignment = VerticalAlignment.center
    var spacing: CGFloat?
    @ViewBuilder let content: Content
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: spacing) { content }
                .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            HStack(alignment: alignment, spacing: spacing) { content }
        }
    }
}

/// A row of chips, which scrolls when it doesn't fit.
struct ChipRow<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        ViewThatFits(in: .horizontal) {
            row
            ScrollView(.horizontal) { row }.scrollIndicators(.hidden)
        }
    }

    private var row: some View { HStack(spacing: 8) { content } }
}

/// Darkens artwork so the text on it can be read, and more so when that is hard:
/// large text reaches further up the picture. 0.75 keeps the text's contrast above
/// 4.5:1 even on white.
struct ArtworkShade: View {
    let stops: [(opacity: Double, location: CGFloat)]
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let least = contrast == .increased || typeSize.isAccessibilitySize ? 0.75 : 0
        LinearGradient(
            stops: stops.map {
                .init(
                    color: Theme.background.opacity(max($0.opacity, least)), location: $0.location)
            },
            startPoint: .top,
            endPoint: .bottom
        )
    }
}

extension View {
    /// A line limit for the usual text sizes. At the accessibility ones it would
    /// leave a word or two of a title.
    func lineLimitUnlessLarge(_ limit: Int) -> some View {
        modifier(LineLimitUnlessLarge(limit: limit))
    }

    /// A capsule behind text. Its round ends would cut into text that wraps, as it
    /// does at the accessibility sizes.
    func pillBackground(_ color: Color) -> some View {
        modifier(PillBackground(color: color))
    }

    /// For a symbol in a shape that doesn't grow with the text: it stops growing
    /// before it spills out.
    func symbolStaysInside() -> some View {
        dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }
}

private struct LineLimitUnlessLarge: ViewModifier {
    let limit: Int
    @Environment(\.dynamicTypeSize) private var typeSize

    func body(content: Content) -> some View {
        content.lineLimit(typeSize.isAccessibilitySize ? nil : limit)
    }
}

private struct PillBackground: ViewModifier {
    let color: Color
    @Environment(\.dynamicTypeSize) private var typeSize

    func body(content: Content) -> some View {
        content.background(
            color,
            in: typeSize.isAccessibilitySize
                ? AnyShape(RoundedRectangle(cornerRadius: 22)) : AnyShape(Capsule()))
    }
}
