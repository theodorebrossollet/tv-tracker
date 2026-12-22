# TV Tracker — iOS app scope (v3)

Builds on `AGENTS.md` (how the app works today) and `docs/scope-v2.md`, which
chose a PWA over a native app. This doc reverses that one decision and says
why; the technical half is `docs/technical-design-ios.md`.

**Status: prep.** Nothing here is built. Reviewed against the code and the
design canvas on 22 December 2026: the open questions are settled (see
"Decisions from the review"), and what the canvas still lacks is listed under
"Still to draw". The canvas ("TV Tracker for iPhone", built on the Marquee
design system) is private. Where it and this doc differ, this doc wins until
the canvas is updated.

## Why now, and what changed

`scope-v2.md` rejected a native app because it meant "maintaining two
codebases indefinitely for a handful of users". That cost is unchanged and is
accepted knowingly. What changed:

- **Push notifications.** `Settings.notifyEnabled` has been a toggle that
  sends nothing since v2. New episodes and movie releases are the feature the
  app is missing most, and a native app makes them reliable (an installed iOS
  PWA can receive Web Push, but it is the weaker path on iOS).
- **Native feel.** Swipe actions, sheets, haptics, Liquid Glass and the
  system tab bar, Keychain autofill and Face ID. The PWA imitates these; a
  SwiftUI app gets them from the platform.
- **The distribution cost is accepted, but not yet paid.** The owner has a free
  Apple account today. That is enough to build the app and run it on their own
  iPhone; the paid Apple Developer Program is needed only for TestFlight and
  push, so it is bought just before the push phase.

## Decisions made

- **SwiftUI, written from scratch.** Not a web-view shell (Capacitor) and not
  React Native. A shell was the cheaper option and was turned down because
  native feel is the point.
- **iPhone only.** No Mac app and no iPad layout for now.
- **Audience: the owner only.** Installed from Xcode with the free account
  first (each install stops opening after 7 days and has to be redone), then
  through TestFlight once the paid membership is bought. No App Store listing.
  TestFlight's internal testing needs no beta review, but builds expire after
  90 days, so a build is re-uploaded at least that often. Public-listing
  requirements (in-app account deletion, review demo account, privacy policy
  page, guideline 4.2) are out of scope, and nothing here should make adopting
  them harder later.
- **The web app stays, and stays the source of truth.** Same database, same
  account, same server. The iOS app is a second client of the same Next.js
  deployment, reached through a new JSON API. Nothing moves off the web.
- **One design system for both.** Marquee, now kept as a design system
  artifact filled from `src/app/globals.css`. Dark only, white accent, amber
  `highlight`, Inter Tight (titles only on iOS). The iOS app translates it to platform idioms
  rather than imitating the web pixel for pixel.

## In the first version

Everything used daily. Items 1 to 8 and 10 run on the free account; item 9
needs the paid one, so it comes last.

1. **Sign in** with nickname and password; the session is stored in the
   Keychain. Face ID to open the app is opt-in, off by default.
2. **Watching**: the hero (next episode ready), Continue watching, upcoming
   episodes and upcoming movies. Mark watched from a button or a leading
   swipe.
3. **Show page**: header, seasons, episodes, mark/unmark episodes and seasons,
   episode ratings, status (watching, paused, stopped, watchlist), Where to
   watch, Start over.
4. **Movie page**: status, rating, Watch again, Where to watch.
5. **Library**: Shows/Movies, Watchlist/Archive, rows or posters.
6. **Search**: shows and movies, add to watchlist, add to a list.
7. **Lists**: view, create, edit, add/remove, together-list ticks.
8. **Discover**: the swipe deck, Pick for tonight, dismiss.
9. **Push notifications**: once a day in the evening, one per show with new
   episodes and one per watchlist movie out on digital. "Mark watched" is
   offered only when it can mean one thing: a single new episode, with nothing
   earlier left to watch. Preferences in Settings, with a test button.
10. **Settings / profile**: nickname, stats, country, streaming services,
    notifications, sign out.

## Stays on the web, linked from the app

Rare or account-level, and each already has a working web screen:

- First-time sign-in with an account code, `/welcome`, and code recovery.
- Change password, Sign out everywhere, Clear all my data.
- Reset history on a title (destructive and rare; may move in later).

## Not in scope

- Widgets, Live Activities, a Share extension, iPad and Mac layouts, offline
  writes. Each is a reasonable follow-up once the app exists.
- A daily digest, and choosing the hour notifications arrive.
- Android.
- Any change to what the web app does, beyond the API and push work the iOS
  app needs.

## Success criteria

- The owner uses the iOS app instead of the PWA for a week without needing the
  web for anything in "In the first version".
- A new episode of a watched show produces one notification per show per day,
  a failed send is retried the next day rather than lost, and "Mark watched"
  works without opening the app.
- Every web test still passes, and the new API is covered by the same kinds
  of tests as pages (gates, per-user isolation).

## Decisions from the review (22 December 2026)

1. **Tab bar**: the system Liquid Glass tab bar, with Search split off to the
   right.
2. **Watching hero**: full-bleed backdrop, as on the web.
3. **Fonts**: Inter Tight for titles, SF Pro for body text.
4. **Notification timing**: once a day at a fixed evening hour, one per show.
   No digest in the first version. TMDB gives a date and no time, so the copy
   says "new today", never "is out".
5. **Movie releases**: digital only, in the Settings country.
6. **Face ID on open**: opt-in, off by default.

## Still to draw

None of this blocks the server work (phases 1 and 2 of the technical design).

**Screens the canvas doesn't have yet:**

- Movie page.
- Search, including "adding to a list".
- Lists, and one list (personal and together).
- Profile and Settings.
- The status sheet and the rating control.
- The show page's Watch and About tabs.
- Empty, loading, error, offline and "being updated" states.

**Corrections to what is drawn:**

- *Watching*: Shrinking sits in Continue watching with nothing ready to watch.
  A caught-up show lives in the Archive, so it belongs under Upcoming episodes
  only.
- *Library*: the Watchlist tab shows watched titles with ratings. Finished shows
  are in the Archive.
- *Discover*: the fourth filter is "Under 2h", not "Tonight". Pick for tonight
  starts from the ✓ on one of your own cards. Shows can't carry the drawn
  "Already watched" button: it is for movies only.
- *Notification settings*: remove the "When" section (choice and time). Keep
  "Which shows".
- *Lock screen*: "new today" wording, and no "Mark watched" on an alert that
  covers two episodes or arrives while you're behind.
- *Sign in*: the line promising Face ID after the first sign-in goes, since it
  is opt-in.
- *Tap targets*: every control gets at least a 44pt touch area. The show page's
  episode checks are drawn at 34pt; they can keep that look with a larger
  touch area around them.
