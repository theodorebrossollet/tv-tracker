import "server-only";

import { ApiError } from "@/lib/api/error";
import { isTmdbMovieId } from "@/lib/show-id";

// What the two `/api/v1/movies/:id` reads share. See `shows.ts` beside it.

export interface MovieContext {
  params: Promise<{ id: string }>;
}

export const noSuchMovie = () =>
  new ApiError("not_found", "We couldn't find that movie.");

/** The id from the path, refused before it can reach TMDB's request path. */
export async function movieIdFrom({ params }: MovieContext): Promise<string> {
  const { id } = await params;
  if (!isTmdbMovieId(id)) throw noSuchMovie();

  return id;
}
