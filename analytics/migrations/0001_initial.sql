-- One row per visit: one person loading one page, once per UTC day.
CREATE TABLE visits (
  id INTEGER PRIMARY KEY,
  site TEXT NOT NULL,
  at TEXT NOT NULL, -- UTC, 2027-01-02T19:04:05Z
  path TEXT NOT NULL,
  title TEXT NOT NULL,
  missing INTEGER NOT NULL DEFAULT 0, -- the 404 page was shown
  ref_host TEXT, -- NULL when the browser sent no referrer
  ref_path TEXT, -- only for links within the site
  country TEXT,
  bot TEXT, -- why it looks automated, or NULL
  asn INTEGER -- network number, only when bot is set
);

CREATE INDEX visits_site_at ON visits (site, at);
CREATE INDEX visits_site_path_at ON visits (site, path, at);

-- Who has been counted today, as hashes nobody can reverse once the day's
-- salt expires.
CREATE TABLE seen (
  hash TEXT PRIMARY KEY,
  day TEXT NOT NULL
) WITHOUT ROWID;

-- GoatCounter's history, loaded by scripts/import_goatcounter.py.
CREATE TABLE goatcounter_hits (
  site TEXT NOT NULL,
  hour TEXT NOT NULL, -- UTC, 2027-01-02T19:00:00Z
  path TEXT NOT NULL,
  ref TEXT NOT NULL, -- GoatCounter's own name for it, such as "Google"
  title TEXT NOT NULL,
  missing INTEGER NOT NULL DEFAULT 0,
  count INTEGER NOT NULL,
  PRIMARY KEY (site, hour, path, ref)
) WITHOUT ROWID;
