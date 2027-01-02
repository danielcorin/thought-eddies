export interface Env {
  DB: D1Database;
  SALTS: KVNamespace;
  LIMITER: RateLimit;
  ACCESS_AUD: string;
  API_TOKEN: string;
}

/** Sites that may send visits, by the origin their pages are served from. */
export const SITES: Record<string, string> = {
  'https://www.danielcorin.com': 'danielcorin.com',
};
export const DEFAULT_SITE = 'danielcorin.com';
