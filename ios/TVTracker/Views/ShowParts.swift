import SwiftUI

/// Where a title can be watched, one country at a time.
struct WatchPart<Screen: Decodable & Sendable>: View {
    let options: WatchOptionsResponse
    /// What `options` came in, to ask it for another country.
    let store: ScreenStore<Screen>
    /// Room above the title, on a page where something comes before it.
    var topPadding: CGFloat = 0
    /// As many countries as are shown, and added, at a time.
    private static var pageSize: Int { 10 }
    @State private var elsewhereLimit = Self.pageSize
    /// The country last asked for, which may not be here yet. The page clears it
    /// when an answer comes.
    @Binding var picked: String?

    var body: some View {
        if let selected = options.selected {
            StackedWhenLarge {
                Text("Where to watch")
                    .font(.sectionTitle)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                countryMenu(options, selected)
            }
            .padding(.horizontal, 16)
            .padding(.top, topPadding)

            if options.isShowing(picked) {
                offers(selected, options.homeUnavailable)
            } else if let failure = store.failure {
                PartFailure(failure: failure) { await store.load() }
            } else {
                PartLoading()
            }
        } else {
            EmptyNote(
                title: "Not available",
                detail: "No streaming, rental or purchase option is listed for it."
            )
        }

        if !options.elsewhere.isEmpty { elsewhere(options.elsewhere) }
    }

    /// A menu with a label of its own: in a list, a bare picker also shows its
    /// title and spreads over the row.
    private func countryMenu(
        _ options: WatchOptionsResponse, _ selected: WatchOptionsResponse.Offers
    ) -> some View {
        let code = picked ?? selected.code
        let name = options.countries.first { $0.code == code }?.name ?? selected.name

        return Menu {
            Picker("Country", selection: country(selected)) {
                ForEach(options.countries) { Text($0.name).tag($0.code) }
            }
        } label: {
            HStack(spacing: 5) {
                Text(name).lineLimitUnlessLarge(1)
                Image(systemName: "chevron.up.chevron.down").font(.caption.weight(.semibold))
            }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(Theme.muted)
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .accessibilityLabel("Country")
        .accessibilityValue(name)
    }

    private func country(_ selected: WatchOptionsResponse.Offers) -> Binding<String> {
        Binding(
            get: { picked ?? selected.code },
            set: { code in
                picked = code
                Task { await store.ask(for: .country(code)) }
            }
        )
    }

    @ViewBuilder
    private func offers(
        _ offers: WatchOptionsResponse.Offers, _ homeUnavailable: Country?
    ) -> some View {
        if let home = homeUnavailable {
            Text("Not available in \(home.name), your country. Showing \(offers.name).")
                .font(.footnote)
                .foregroundStyle(Theme.muted)
                .padding(.horizontal, 16)
                .padding(.bottom, 8)
        }

        VStack(alignment: .leading, spacing: 14) {
            ServiceGroup(label: "Stream", services: offers.stream)
            ServiceGroup(label: "Free", services: offers.free)
            ServiceGroup(label: "Rent", services: offers.rent)
            ServiceGroup(label: "Buy", services: offers.buy)

            Rectangle().fill(Theme.border).frame(height: 1)
            StackedWhenLarge(spacing: 16) {
                WebButton(text: "Data from JustWatch", url: URL(string: "https://www.justwatch.com/"))
                WebButton(text: "Open on TMDB", url: offers.link)
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: .rect(cornerRadius: 16))
        .padding(.horizontal, 16)
    }

    @ViewBuilder
    private func elsewhere(_ countries: [WatchOptionsResponse.Elsewhere]) -> some View {
        SectionTitle("Also on your services")
        Text(
            """
            Not on your services where you are, but on them in these countries. Watching from \
            there usually means a VPN, which most services' terms forbid.
            """
        )
        .font(.footnote)
        .foregroundStyle(Theme.muted)
        .padding(.horizontal, 16)
        .padding(.bottom, 8)

        ForEach(countries.prefix(elsewhereLimit)) { country in
            FactRow(label: country.name, value: country.services.map(\.name).joined(separator: ", "))
        }
        MoreButton(left: countries.count - elsewhereLimit, step: Self.pageSize) {
            elsewhereLimit += Self.pageSize
        }
    }
}

private struct ServiceGroup: View {
    let label: String
    let services: [StreamingService]
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if !services.isEmpty {
            StackedWhenLarge(alignment: .top, spacing: 8) {
                Text(label)
                    .foregroundStyle(Theme.muted)
                    .frame(width: typeSize.isAccessibilitySize ? nil : 60, alignment: .leading)
                    .frame(minHeight: 28)
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(services) { service in
                        HStack(spacing: 9) {
                            Artwork(url: service.logoUrl)
                                .frame(width: 28, height: 28)
                                .clipShape(.rect(cornerRadius: 7))
                            Text(service.name).fontWeight(.medium)
                        }
                    }
                }
            }
            .font(.footnote)
        }
    }
}

/// Opens a web page. A button rather than a `Link`, which a list row can stretch
/// over everything beside it.
private struct WebButton: View {
    let text: String
    let url: URL?
    @Environment(\.openURL) private var openURL

    var body: some View {
        if let url {
            Button {
                openURL(url)
            } label: {
                Text(text)
                    .font(.caption)
                    .underline()
                    .foregroundStyle(Theme.muted)
                    .frame(minHeight: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(.isLink)
        }
    }
}

struct AboutPart: View {
    let show: ShowResponse
    let store: ScreenStore<ShowAboutResponse>
    let site: URL

    var body: some View {
        if let overview = show.overview {
            Text(overview)
                .font(.subheadline)
                .foregroundStyle(Theme.muted)
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
        }

        Part(store: store) { about in
            if !about.trailers.isEmpty {
                TrailerCard(trailers: about.trailers, artwork: show.backdropUrl, site: site)
            }
        }

        FactRow(label: "Network", value: show.network)
        FactRow(label: "Genres", value: show.genres)
        FactRow(label: "Episodes", value: "\(show.watchedCount) watched of \(show.airedCount) aired")
        FactRow(label: "Episode data", value: "Refreshed \(Format.day(show.refreshedAt))")
    }
}

/// Plays the trailer in place. Until the tap it shows the title's own artwork, so
/// YouTube hears nothing before it, as on the web.
struct TrailerCard: View {
    let trailers: [Trailer]
    let artwork: URL?
    let site: URL
    @State private var picked: String?
    @State private var isPlaying = false

    var body: some View {
        let trailer = trailers.first { $0.id == picked } ?? trailers[0]

        VStack(alignment: .leading, spacing: 4) {
            Group {
                if isPlaying {
                    TrailerPlayer(trailer: trailer, site: site)
                        // Nothing keeps talking under another page.
                        .onDisappear { isPlaying = false }
                } else {
                    poster(trailer)
                }
            }
            .aspectRatio(16 / 9, contentMode: .fit)
            .clipShape(.rect(cornerRadius: 16))
            .padding(.horizontal, 16)

            if isPlaying {
                // Some videos may only be played on YouTube itself.
                WebButton(text: "Open in YouTube", url: trailer.url)
                    .padding(.horizontal, 16)
            }

            if trailers.count > 1 {
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        ForEach(trailers) { choice in
                            Chip(text: choice.label, selected: choice.id == trailer.id) {
                                picked = choice.id
                                isPlaying = false
                            }
                        }
                    }
                    .padding(.horizontal, 16)
                }
                .scrollIndicators(.hidden)
            }
        }
        .padding(.vertical, 8)
    }

    private func poster(_ trailer: Trailer) -> some View {
        Button {
            isPlaying = true
        } label: {
            Artwork(url: artwork)
                .overlay { ArtworkShade(stops: [(0.35, 0), (0.35, 1)]) }
                .overlay {
                    Image(systemName: "play.fill")
                        .font(.title2)
                        .symbolStaysInside()
                        .foregroundStyle(Theme.onAccent)
                        .frame(width: 60, height: 60)
                        .background(Theme.accent, in: .circle)
                }
                .overlay(alignment: .bottom) {
                    Text(trailer.name)
                        .font(.footnote.weight(.medium))
                        .lineLimitUnlessLarge(1)
                        .padding(10)
                }
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Play trailer: \(trailer.name)")
    }
}

/// A name and its value. Nothing without a value.
struct FactRow: View {
    let label: String
    let value: String?
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if let value {
            StackedWhenLarge(spacing: 12) {
                Text(label)
                Spacer(minLength: 0)
                Text(value)
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(typeSize.isAccessibilitySize ? .leading : .trailing)
            }
            .font(.subheadline)
            .padding(.vertical, typeSize.isAccessibilitySize ? 12 : 0)
            .padding(.horizontal, 16)
            .frame(minHeight: 48)
            .overlay(alignment: .bottom) {
                Rectangle().fill(Theme.border).frame(height: 1).padding(.leading, 16)
            }
            .accessibilityElement(children: .combine)
        }
    }
}
