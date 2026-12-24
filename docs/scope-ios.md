# TV Tracker — iOS app scope (v3)

Builds on `AGENTS.md` (how the app works today) and `docs/scope-v2.md`, which
chose a PWA over a native app. This doc reverses that one decision and says
why; the technical half is `docs/technical-design-ios.md`.

**Status: built, not yet used for the week in "Success criteria".** Notifications
also wait for the paid Apple membership. Reviewed against the code and the design canvas on 22 December 2026: the open questions are
settled (see "Decisions from the review") and the canvas was brought in line the
same day (see "What the canvas covers"). The canvas ("TV Tracker for iPhone",
built on the Marquee design system) is private. Where it and this doc differ,
this doc wins.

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
9. **Push notifications**: once a day at an hour you pick, one per show with new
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
- A daily digest.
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
   right. It stays visible on every pushed screen (show, movie, list, profile,
   notification settings); only sheets cover it.
2. **Watching hero**: full-bleed backdrop, as on the web.
3. **Fonts**: Inter Tight for titles, SF Pro for body text.
4. **Notification timing**: once a day at an hour picked in the app's settings
   (18:00 to start with, in the phone's time zone), one per show.
   No digest in the first version. TMDB gives a date and no time, so the copy
   says "new today", never "is out".
5. **Movie releases**: digital only, in the Settings country.
6. **Face ID on open**: opt-in, off by default.

## What the canvas covers

Every screen in the first version is drawn:

- *Core*: Watching, show page (Episodes, Watch, About), Library, Discover.
- *Titles*: movie page, status sheet (show and movie), an episode with its
  rating.
- *Finding and keeping*: Search, adding to a list, Lists, a personal list, a
  together list, Profile and Settings.
- *Push and sign-in*: lock screen, notification settings, sign in.
- *When something is missing or wrong*: empty, loading, offline, couldn't load,
  being updated.

Choices made while drawing, to confirm on a phone:

- **Ratings are two rows of five**, not the web's strip of ten: ten steps
  across an iPhone are about 32pt wide each, under the 44pt minimum. An episode is rated
  from a sheet that opens when its row is tapped.
- **The movie page uses the backdrop header** the show page has, instead of the
  web's small poster.
- **A movie's status opens the status sheet**, as a show's does. On the canvas a
  tap on "On watchlist" removes the movie, which is easy to do by accident.
- **Search's field sits at the bottom**, where iOS 26 puts it for a tab bar
  with a search role.
- **Only a title just added from Search can be taken off there.** The web's
  button also removes one that was already tracked, which for a watched movie
  deletes its date and rating. Those show their status instead.
- **A trailer plays in place**, in the same YouTube player as the web's, and shows
  the title's own artwork until then, so YouTube hears nothing before the tap.
  "Open in YouTube" stays beside it, because some videos only play there.
- **"Unmark all" on a season asks first**, unlike the web: it deletes that
  season's ratings and dates, and a thumb slips more easily than a mouse.
- **The Library opens as posters**, where the web starts with rows, and the
  phone keeps its own choice. A long section shows 30 titles and "Show more". A
  status is changed from the title's page, not from its row.
- **Titles are put on a list from the list or from the title's page.** The Search
  tab only adds to the watchlist. The list's own search can also take a title
  off, as drawn, where the web's only adds.
- **A list opens as rows**, because the posters have no room for ticks, and the
  phone keeps its own choice. "Mark watched" and "Remove from list" are in a
  row's menu.
- **A Discover card opens the title's page for its details**, where the web's
  unfolds. The card itself says how long a movie is and which services stream it.
- **"Open with Face ID" locks the app every time it is left**, not only at launch,
  and closes an open sheet. The passcode works too, so a face it doesn't recognise
  never shuts anyone out.
- **Country and streaming services open pages of their own**, each with a search:
  there are several hundred services. The services an account has are listed first.
- **Hidden suggestions are shown again from the web's settings**, which the profile
  links to.
- **A tapped notification opens the title on the Watching tab**, closing a sheet
  that was open.
- **Smaller-looking controls keep a 44pt touch area** around them (chips,
  episode checks, the avatar).

Pick for tonight's result and the small forms and confirmations (new list, edit
list, Start over, Watch again) are not drawn. They follow the web's wording and
the status sheet's look.
