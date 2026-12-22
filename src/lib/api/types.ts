import type { ApiErrorCode } from "@/lib/api/error";

// The API's contract, typed once. What the iPhone app decodes.
//
// `tests/api-fixtures/*.json` holds one real response per type here, checked
// against the handlers by vitest and decoded by the Swift tests, so a field
// renamed on one side fails a test on the other. Installed builds linger for
// months: add fields freely, and never rename or remove one within `/api/v1`.
//
// Dates are ISO 8601 strings.

/** Every response that isn't a success. */
export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    /** A sentence safe to show the user. */
    message: string;
  };
}

/** `POST /api/v1/auth/login`, from `{ nickname, password }`. */
export interface LoginResponse {
  /** Sent once. The app keeps it in the Keychain; the server only has a hash. */
  token: string;
}

/** `GET /api/v1/me` */
export interface MeResponse {
  nickname: string;
  stats: {
    minutesWatched: number;
    episodesWatched: number;
    moviesWatched: number;
    showsFinished: number;
    memberSince: string;
  };
  settings: {
    notifyEnabled: boolean;
    /** ISO 3166-1 alpha-2, or null until one is picked. */
    country: string | null;
    /** TMDB ids of the streaming services the account has. */
    providerIds: number[];
  };
}
