import Foundation
import Testing

@testable import TVTracker

private func date(_ text: String) throws -> Date {
    try Date(text, strategy: .iso8601WithMilliseconds)
}

struct FormattingTests {
    @Test func runtimes() {
        #expect(Format.runtime(49) == "49m")
        #expect(Format.runtime(60) == "1h")
        #expect(Format.runtime(95) == "1h 35m")
        #expect(Format.watchTime(45) == "45m")
        #expect(Format.watchTime(119) == "1h")
        #expect(Format.watchTime(72_250) == "1,204h")
    }

    @Test func episodes() {
        #expect(Format.episode(2, 7) == "S2 · E7")
    }

    @Test func initials() {
        #expect(Format.initials("robin") == "R")
        #expect(Format.initials("Robin van Dale") == "RD")
        #expect(Format.initials("(robin)") == "R")
        #expect(Format.initials("--") == "?")
        #expect(Format.initials(nil) == "?")
    }

    /// Midnight Eastern is the evening before in California: the day must not move.
    @Test func airDatesAreReadInUTC() throws {
        let now = try date("2026-12-22T18:00:00.000Z")
        #expect(CalendarDay.short(try date("2026-12-24T05:00:00.000Z"), now: now) == "24 Dec")
        #expect(CalendarDay.short(try date("2027-01-03T05:00:00.000Z"), now: now) == "3 Jan 2027")
        #expect(CalendarDay.long("2026-12-24", now: now) == "Thu 24 Dec")
    }

    @Test func daysAwayCountsFromTheEasternDate() throws {
        let airs = try date("2026-12-24T05:00:00.000Z")
        // 03:00 UTC on the 23rd is still the 22nd in New York.
        #expect(CalendarDay.daysAway(airs, now: try date("2026-12-23T03:00:00.000Z")) == 2)
        #expect(CalendarDay.daysAway(airs, now: try date("2026-12-23T06:00:00.000Z")) == 1)
        #expect(CalendarDay.daysAway(airs, now: try date("2026-12-30T06:00:00.000Z")) == 0)
    }

    @Test func labelsHoldUntilTheEasternDateTurns() throws {
        let said = try date("2026-12-22T23:00:00.000Z")
        #expect(CalendarDay.isSameEasternDay(said, as: try date("2026-12-23T04:59:00.000Z")))
        #expect(!CalendarDay.isSameEasternDay(said, as: try date("2026-12-23T05:01:00.000Z")))
    }

    @Test func firstRowsKeepTheirDays() throws {
        let screen: WatchingResponse = try APIClient.decode(fixture("watching"))
        #expect(screen.upcoming.rowCount == 3)
        #expect(screen.upcoming.firstRows(2).map(\.day) == ["2026-12-23", "2026-12-24"])
        #expect(screen.upcoming.firstRows(15).rowCount == 3)
    }

    @Test func averagesHaveOneDecimal() {
        #expect(Format.average(8) == "8.0")
        #expect(Format.average(8.25) == "8.3")
        #expect(Format.average(7.04) == "7.0")
    }

    @Test func theStarIsSpokenAsAWord() {
        #expect(Format.spoken("S1 · E2 · ★ 9") == "S1 · E2 · rated 9")
        #expect(Format.spoken("Up next") == "Up next")
    }

    /// A moment is on the phone's own calendar day, unlike an air date.
    @Test func momentsAreLocal() throws {
        let late = try Date("2026-10-01T22:30:00.000Z", strategy: .iso8601WithMilliseconds)
        let paris = try #require(TimeZone(identifier: "Europe/Paris"))
        #expect(Format.day(late, timeZone: .gmt) == "1 Oct 2026")
        #expect(Format.day(late, timeZone: paris) == "2 Oct 2026")
        #expect(Format.days(late, late, timeZone: .gmt) == "1 Oct 2026")
        #expect(Format.days(late, late + 86_400, timeZone: .gmt) == "1 Oct 2026 – 2 Oct 2026")
        #expect(Format.days(nil, nil) == nil)
    }

    @Test func hoursAreWrittenAsThePhoneWritesThem() {
        #expect(Format.hour(18, locale: Locale(identifier: "en_GB")) == "18:00")
        #expect(Format.hour(0, locale: Locale(identifier: "en_GB")) == "00:00")
        #expect(Format.hour(18, locale: Locale(identifier: "en_US")).hasPrefix("6:00"))
    }

    /// On the web's calendar, wherever the phone is.
    @Test func monthsAreInUTC() throws {
        let moment = try Date("2026-03-01T00:30:00.000Z", strategy: .iso8601WithMilliseconds)
        #expect(Format.month(moment) == "Mar 2026")
    }
}
