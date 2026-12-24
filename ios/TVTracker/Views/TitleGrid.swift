import SwiftUI

// Titles as posters or rows, in the Library and on a list.

/// Kept on the phone, by screen. The website has one of its own for all.
enum TitleLayout: String {
    case posters, rows

    var other: TitleLayout { self == .posters ? .rows : .posters }

    var symbol: String { self == .posters ? "square.grid.2x2" : "list.bullet" }

    var spacing: CGFloat { self == .posters ? 14 : 8 }

    func columns(_ typeSize: DynamicTypeSize) -> [GridItem] {
        let posters = typeSize.isAccessibilitySize ? 2 : 3
        return Array(
            repeating: GridItem(.flexible(), spacing: 10, alignment: .top),
            count: self == .posters ? posters : 1)
    }
}

extension LibraryTitle {
    var line: String {
        [detail, rating].compactMap { $0 }.joined(separator: " · ")
    }

    /// The posters show less than this, so it is said for both.
    var spokenDetail: String {
        [isDone ? "Done" : nil, detail, rating.map { "Rated \($0.dropFirst(2))" }]
            .compactMap { $0 }
            .filter { !$0.isEmpty }
            .joined(separator: ", ")
    }
}

struct PosterCell: View {
    let title: LibraryTitle
    let isQuiet: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Artwork(url: title.posterUrl)
                .aspectRatio(2 / 3, contentMode: .fit)
                .opacity(isQuiet ? 0.7 : 1)
                .overlay(alignment: .topTrailing) {
                    if title.isDone {
                        Image(systemName: "checkmark")
                            .font(.caption2.weight(.bold))
                            .symbolStaysInside()
                            .foregroundStyle(Theme.onAccent)
                            .frame(width: 22, height: 22)
                            .background(Theme.accent, in: .circle)
                            .padding(6)
                    }
                }
                .overlay(alignment: .bottomLeading) {
                    if let rating = title.rating {
                        Text(rating)
                            .font(.caption2.weight(.semibold))
                            .monospacedDigit()
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(Theme.background.opacity(0.75), in: .capsule)
                            .padding(6)
                    }
                }
                .clipShape(.rect(cornerRadius: 10))
            Text(title.name)
                .font(.caption.weight(.medium))
                .foregroundStyle(isQuiet ? Theme.muted : Theme.foreground)
                .lineLimitUnlessLarge(1)
        }
    }
}
