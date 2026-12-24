import type { PushPayload } from "@/lib/api/types";
import { formatAirDateShort } from "@/lib/format";
import type { NewEpisode, NewMovie } from "@/lib/queries";
import { airDay, rowDetail } from "@/lib/upcoming-days";

// What each notification says. Pure: `lib/services/notify.ts` decides what to
// send, and `lib/apns.ts` sends it.

/**
 * "New today", or the date when it isn't `today`, the account's own: a run made
 * up a day late, or an early hour in Europe, where the Eastern date is still
 * yesterday's. Never a time, because TMDB gives none.
 */
function whenNew(days: string[], today: string): string {
  const words = days.map((day) =>
    day === today ? "today" : `on ${formatAirDateShort(day)}`,
  );

  return `New ${new Intl.ListFormat("en-GB").format(words)}`;
}

/**
 * One show's new episodes, in order. `onlyOneLeft`: the show has nothing else
 * aired and unwatched, so "Mark watched" can only mean this one.
 */
export function episodesPayload(
  episodes: NewEpisode[],
  { today, onlyOneLeft }: { today: string; onlyOneLeft: boolean },
): PushPayload {
  const [first] = episodes;
  const days = [...new Set(episodes.map(({ airDate }) => airDay(airDate)))];
  const markable = episodes.length === 1 && onlyOneLeft;

  return {
    aps: {
      alert: {
        title: first.showName,
        body: `${whenNew(days.sort(), today)}: ${rowDetail({ episodes })}`,
      },
      sound: "default",
      "thread-id": `show-${first.showId}`,
      category: markable ? "EPISODE" : "TITLE",
    },
    kind: "show",
    id: first.showId,
    ...(markable && { episodeId: first.episodeId }),
  };
}

export function moviePayload(movie: NewMovie, today: string): PushPayload {
  return {
    aps: {
      alert: {
        title: movie.title,
        body: `${whenNew([airDay(movie.releaseDate)], today)}: digital release`,
      },
      sound: "default",
      "thread-id": `movie-${movie.movieId}`,
      category: "TITLE",
    },
    kind: "movie",
    id: movie.movieId,
  };
}

export const TEST_PAYLOAD: PushPayload = {
  aps: {
    alert: { title: "TV Tracker", body: "Notifications work on this phone." },
    sound: "default",
  },
};
