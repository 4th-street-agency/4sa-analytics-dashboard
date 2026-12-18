-- 4SA analytics MVP schema. Applied by core/db/migrate.mjs, which runs every statement in order.
-- Every statement is idempotent (IF NOT EXISTS), so running it again changes nothing.
-- Statements are split on a semicolon at the end of a line: keep one statement per block and no
-- semicolons at line ends inside a statement.
-- No raw IP address is stored anywhere. Tokens and sessions are stored only as keyed hashes.

CREATE TABLE IF NOT EXISTS a_events (
  id bigserial PRIMARY KEY,
  ts timestamptz NOT NULL DEFAULT now(),
  env text NOT NULL,
  visitor text NOT NULL,
  session text NOT NULL,
  type text NOT NULL CHECK (type IN ('pageview', 'engage', 'lead')),
  path text,
  title text,
  referrer_host text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_term text,
  utm_content text,
  channel text,
  device text,
  browser text,
  country text,
  lead_kind text CHECK (lead_kind IS NULL OR lead_kind IN ('form', 'call', 'email')),
  lead_target text,
  engaged_ms int,
  is_test bool NOT NULL DEFAULT false
);

-- Internal traffic (0.6.0): the team's and the client's own visits. Tagged, never dropped, and left out of every
-- figure unless the dashboard asks for them. internal_reason is 'device' (the tracker's device tag) or 'ip'
-- (ANALYTICS_INTERNAL_IPS). The address itself is never stored.
ALTER TABLE a_events ADD COLUMN IF NOT EXISTS is_internal bool NOT NULL DEFAULT false;

ALTER TABLE a_events ADD COLUMN IF NOT EXISTS internal_reason text;

CREATE INDEX IF NOT EXISTS a_events_env_ts ON a_events (env, ts);

CREATE INDEX IF NOT EXISTS a_events_env_type_ts ON a_events (env, type, ts);

CREATE INDEX IF NOT EXISTS a_events_env_session ON a_events (env, session);

-- Not in the contract list: used to tell new visitors from returning ones without a full scan.
CREATE INDEX IF NOT EXISTS a_events_env_visitor_ts ON a_events (env, visitor, ts);

CREATE TABLE IF NOT EXISTS a_people (
  email text PRIMARY KEY CHECK (email = lower(email)),
  added_at timestamptz NOT NULL DEFAULT now(),
  added_by text,
  last_sign_in timestamptz
);

-- People added on Settings, People. A row grants sign-in while removed_at is null. a_people is only the sign-in record.
CREATE TABLE IF NOT EXISTS a_access (
  email text PRIMARY KEY CHECK (email = lower(email)),
  added_by text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  removed_by text,
  removed_at timestamptz
);

CREATE TABLE IF NOT EXISTS a_tokens (
  hash text PRIMARY KEY,
  email text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE TABLE IF NOT EXISTS a_sessions (
  hash text PRIMARY KEY,
  email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS a_rate (
  key text NOT NULL,
  window_start timestamptz NOT NULL,
  count int NOT NULL DEFAULT 0,
  PRIMARY KEY (key, window_start)
);

CREATE TABLE IF NOT EXISTS a_funnels (
  id text PRIMARY KEY,
  name text NOT NULL,
  steps jsonb NOT NULL,
  target numeric NOT NULL,
  pinned bool NOT NULL DEFAULT false
);

-- Leads someone removed in the dashboard (for example a test, a spam form or a share click). The event stays in
-- a_events; a row here leaves it out of every lead figure until it is restored.
CREATE TABLE IF NOT EXISTS a_lead_removals (
  event_id bigint PRIMARY KEY,
  removed_by text NOT NULL,
  removed_at timestamptz NOT NULL DEFAULT now(),
  note text
);

-- Target prompts (0.8.0): the questions the site wants AI answers to cite it for, checked through Monid on the site's
-- own key (MONID_API_KEY). A deleted prompt keeps its row (deleted_at) so its checks still count toward the month's spend.
CREATE TABLE IF NOT EXISTS a_prompts (
  id text PRIMARY KEY,
  text text NOT NULL,
  topic text,
  engines text[] NOT NULL,
  active bool NOT NULL DEFAULT true,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

-- One row per engine per check. ok false is a failed call (timeout, provider error, empty wallet): "no answer",
-- never "not found". cited and named are null when ok is false; named is also null when no brand names are set.
CREATE TABLE IF NOT EXISTS a_prompt_runs (
  id bigserial PRIMARY KEY,
  prompt_id text NOT NULL,
  engine text NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  ok bool NOT NULL,
  error text,
  cited bool,
  named bool,
  position int,
  sources jsonb,
  brands jsonb,
  excerpt text,
  cost_micro int NOT NULL DEFAULT 0,
  monid_run_id text,
  attempts int NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS a_prompt_runs_prompt ON a_prompt_runs (prompt_id, engine, checked_at);

CREATE INDEX IF NOT EXISTS a_prompt_runs_checked ON a_prompt_runs (checked_at);

-- The one settings row for target prompts: what to look for in the answers, where the engines ask from, how often.
-- sweep_until is no longer used: the sweep is the prompts job, and its lease is in a_jobs. The column stays so a site
-- that already has it migrates without a change.
CREATE TABLE IF NOT EXISTS a_prompt_settings (
  id int PRIMARY KEY CHECK (id = 1),
  domain text,
  brand_names text[] NOT NULL DEFAULT '{}',
  country text NOT NULL DEFAULT 'US',
  cadence text NOT NULL DEFAULT 'weekly' CHECK (cadence IN ('weekly', 'daily', 'off')),
  updated_by text,
  updated_at timestamptz,
  sweep_until timestamptz
);

INSERT INTO a_prompt_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Round 2: checks can be turned off. A site created before this has the older check, so it is replaced; running it twice is safe.
ALTER TABLE a_prompt_settings DROP CONSTRAINT IF EXISTS a_prompt_settings_cadence_check, ADD CONSTRAINT a_prompt_settings_cadence_check CHECK (cadence IN ('weekly', 'daily', 'off'));

-- ---------- Search Dashboard rollup ----------
-- Every table below is written once here, in Workstream 0 of the rollup plan, so the feature workstreams only fill in
-- code. A failed outside call is stored with its error, never as an empty result.

-- Search Console: the one connection row. The refresh token is sealed with ANALYTICS_SECRET (seal.ts) and never
-- returned. error holds the last plain reason the grant could not be used.
CREATE TABLE IF NOT EXISTS a_google (
  id int PRIMARY KEY CHECK (id = 1),
  property text,
  grant_sealed text,
  granted_by text,
  granted_at timestamptz,
  error text
);

INSERT INTO a_google (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Search Console rows by day, query, page and device, kept 16 months. Google's anonymized query is stored as ''.
CREATE TABLE IF NOT EXISTS a_gsc_rows (
  day date NOT NULL,
  query text NOT NULL,
  page text NOT NULL,
  device text NOT NULL,
  clicks int NOT NULL,
  impressions int NOT NULL,
  ctr real NOT NULL,
  position real NOT NULL,
  PRIMARY KEY (day, query, page, device)
);

CREATE INDEX IF NOT EXISTS a_gsc_rows_page_day ON a_gsc_rows (page, day);

-- Scheduled work (jobs.ts): one row per job, with the lease that keeps two runs of it from overlapping. more is what
-- the job said last time: true means work is left, so it runs again on the next call that day. runs_today counts its
-- runs on runs_day (site time zone), at most 12.
CREATE TABLE IF NOT EXISTS a_jobs (
  id text PRIMARY KEY,
  lease_until timestamptz,
  last_run_at timestamptz,
  last_ok_at timestamptz,
  runs_today int NOT NULL DEFAULT 0,
  runs_day date,
  more bool NOT NULL DEFAULT false,
  note text,
  error text
);

-- Paid calls per provider per month (YYYY-MM in the site time zone), checked against each provider's cap (spend.ts).
-- units counts calls, micro counts micro dollars.
CREATE TABLE IF NOT EXISTS a_spend (
  provider text NOT NULL,
  month text NOT NULL,
  units int NOT NULL DEFAULT 0,
  micro bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (provider, month)
);

-- Suggestions: each detector finding has a stable identity, so it is raised once and opens one gap.
CREATE TABLE IF NOT EXISTS a_alerts (
  id bigserial PRIMARY KEY,
  kind text NOT NULL,
  identity text NOT NULL UNIQUE,
  detected_at timestamptz NOT NULL DEFAULT now(),
  detail jsonb NOT NULL DEFAULT '{}',
  gap_id bigint
);

CREATE TABLE IF NOT EXISTS a_gaps (
  id bigserial PRIMARY KEY,
  kind text NOT NULL,
  title text NOT NULL,
  summary text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}',
  priority text NOT NULL DEFAULT 'p2' CHECK (priority IN ('p1', 'p2', 'p3')),
  status text NOT NULL DEFAULT 'suggested' CHECK (status IN ('suggested', 'in_progress', 'published', 'dismissed')),
  path text,
  target_date date,
  notion_page_id text,
  published_url text,
  published_at timestamptz,
  measure_after timestamptz,
  measured_at timestamptz,
  verdict text CHECK (verdict IS NULL OR verdict IN ('improved', 'no_change', 'declined', 'inconclusive')),
  impact jsonb,
  brief_md text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS a_gaps_status ON a_gaps (status, target_date);

-- Keywords: DataForSEO data cached per keyword, and the targets to write new or improve.
CREATE TABLE IF NOT EXISTS a_keywords (
  keyword text PRIMARY KEY,
  volume int,
  difficulty int,
  cpc real,
  intent text,
  fetched_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS a_keyword_targets (
  keyword text PRIMARY KEY,
  action text NOT NULL CHECK (action IN ('write', 'improve')),
  page text,
  position real,
  impressions int,
  topic text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'rejected', 'done')),
  refreshed_at timestamptz NOT NULL DEFAULT now()
);

-- Competitors the team added, their organic snapshots, and domain authority for the site and each competitor.
CREATE TABLE IF NOT EXISTS a_competitors (
  domain text PRIMARY KEY,
  name text NOT NULL,
  aliases text[] NOT NULL DEFAULT '{}',
  added_by text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS a_competitor_snapshots (
  id bigserial PRIMARY KEY,
  domain text NOT NULL,
  taken_at timestamptz NOT NULL DEFAULT now(),
  organic_keywords int,
  organic_traffic int,
  top_keywords jsonb
);

CREATE INDEX IF NOT EXISTS a_competitor_snapshots_domain ON a_competitor_snapshots (domain, taken_at);

CREATE TABLE IF NOT EXISTS a_authority (
  domain text PRIMARY KEY,
  rank int,
  backlinks int,
  referring_domains int,
  fetched_at timestamptz NOT NULL DEFAULT now()
);

-- Site health: findings are reconciled, not appended. A fixed one gets resolved_at; it is not deleted.
CREATE TABLE IF NOT EXISTS a_site_issues (
  id bigserial PRIMARY KEY,
  kind text NOT NULL,
  url text NOT NULL,
  severity text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}',
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  UNIQUE (kind, url)
);

CREATE TABLE IF NOT EXISTS a_pagespeed (
  id bigserial PRIMARY KEY,
  url text NOT NULL,
  strategy text NOT NULL,
  taken_at timestamptz NOT NULL DEFAULT now(),
  performance int,
  lcp_ms int,
  cls real,
  inp_ms int,
  error text
);

CREATE INDEX IF NOT EXISTS a_pagespeed_url ON a_pagespeed (url, strategy, taken_at);

-- The AI audit: one row per audit, run in steps by the audit job, and its graded pages.
CREATE TABLE IF NOT EXISTS a_audits (
  id bigserial PRIMARY KEY,
  domain text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
  step text,
  progress int NOT NULL DEFAULT 0,
  result jsonb,
  cost_micro bigint NOT NULL DEFAULT 0,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error text
);

CREATE TABLE IF NOT EXISTS a_audit_pages (
  id bigserial PRIMARY KEY,
  audit_id bigint NOT NULL,
  url text NOT NULL,
  pillars jsonb NOT NULL,
  score int NOT NULL
);

CREATE INDEX IF NOT EXISTS a_audit_pages_audit ON a_audit_pages (audit_id);

-- The visibility score, one row per day. A day with no data has no row.
CREATE TABLE IF NOT EXISTS a_scores (
  day date PRIMARY KEY,
  score int NOT NULL,
  parts jsonb NOT NULL
);

-- The site's own pages in chunks, with their embeddings. No pgvector: similarity is computed in TypeScript, and
-- only vectors from the same model are compared.
CREATE TABLE IF NOT EXISTS a_content_chunks (
  url text NOT NULL,
  chunk int NOT NULL,
  text text NOT NULL,
  model text NOT NULL,
  embedding real[] NOT NULL,
  indexed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (url, chunk)
);

-- Agent access: one row per tool call, for the Connections row. Arguments are never stored.
CREATE TABLE IF NOT EXISTS a_mcp_calls (
  id bigserial PRIMARY KEY,
  tool text NOT NULL,
  called_at timestamptz NOT NULL DEFAULT now(),
  ok bool NOT NULL
);

-- Notion: the database the team picked for briefs, and the property names mapped by reading it.
CREATE TABLE IF NOT EXISTS a_notion (
  id int PRIMARY KEY CHECK (id = 1),
  database_id text,
  database_title text,
  title_prop text,
  status_prop text,
  date_prop text,
  url_prop text,
  error text
);

INSERT INTO a_notion (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- The tone of an answer, read once on the site's own OpenAI or Gemini key and kept (answers.ts). Null is not read yet.
ALTER TABLE a_prompt_runs ADD COLUMN IF NOT EXISTS tone text;
-- 0.12.0: the whole answer as the engine gave it, up to 20,000 characters with its line breaks (excerpt stays the
-- first 600 characters, on one line, for matching and tone). Null on checks from before.
ALTER TABLE a_prompt_runs ADD COLUMN IF NOT EXISTS answer text;
-- 0.23.0: the same answer with its formatting, as markdown, up to 40,000 characters. Null when the engine sent none.
ALTER TABLE a_prompt_runs ADD COLUMN IF NOT EXISTS answer_md text;
-- 0.23.0: the businesses the answer recommends, in its order, read in the same call as the tone (answers.ts). Null is not
-- read yet, [] is nobody recommended, and a null entry is a business the answer gives no name for. place is the site's
-- 1-based place among them, null when it is not one of them.
ALTER TABLE a_prompt_runs ADD COLUMN IF NOT EXISTS picks jsonb;
ALTER TABLE a_prompt_runs ADD COLUMN IF NOT EXISTS place int;

-- How far the Search Console sync has pulled for the property, kept after each batch, so a failed run carries on from
-- there instead of starting the 16 month backfill again (gsc.ts). Null before the first batch and after a new property.
ALTER TABLE a_google ADD COLUMN IF NOT EXISTS synced_from date;

ALTER TABLE a_google ADD COLUMN IF NOT EXISTS synced_to date;

-- Agent keys: keys the dashboard issues for the MCP endpoint, beside the optional ANALYTICS_MCP_KEY setting.
-- Only the SHA-256 hash of a key is stored, never the key. key_prefix is its first characters ("ak_" and 8 more), shown
-- in Settings and used to find the row before the hashes are compared. scope 'read' sees and calls only the read only
-- tools. A revoked key keeps its row (revoked_at), so its calls stay explained in a_mcp_calls.
CREATE TABLE IF NOT EXISTS a_mcp_keys (
  id bigserial PRIMARY KEY,
  label text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('full', 'read')),
  key_hash text NOT NULL UNIQUE,
  key_prefix text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS a_mcp_keys_prefix ON a_mcp_keys (key_prefix);

-- Which key made an agent call: an a_mcp_keys id, or null for ANALYTICS_MCP_KEY. Never the key itself.
ALTER TABLE a_mcp_calls ADD COLUMN IF NOT EXISTS key_id bigint;

-- Page map (page-map.ts): the site's own URL map, imported as CSV, one row per old URL in file order. An import
-- replaces every row; Remove URL map deletes them. decision is kept as written (keep, retire, review, ignore, new or
-- anything else); the page shows an unknown one as it is.
CREATE TABLE IF NOT EXISTS a_page_map (
  id bigserial PRIMARY KEY,
  row_no int NOT NULL,
  old_url text NOT NULL,
  old_path text NOT NULL,
  new_url text,
  decision text,
  reason text,
  notes text,
  status_code text,
  live_status text,
  redirect_target text,
  has_clicks text,
  has_backlinks text,
  imported_by text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now()
);

-- Site health's latest complete crawl (health.ts): one row per page as the site means it (pagesOf), with the status
-- and title the crawl saw. Each complete crawl replaces it. The Page map reads it.
CREATE TABLE IF NOT EXISTS a_crawl_pages (
  url text PRIMARY KEY,
  status int,
  title text,
  seen_at timestamptz NOT NULL
);

-- ---------- Optimize: heatmaps and A/B tests ----------

-- Heatmaps: one row per recorded click. selector is a short CSS path the tracker built (ids, data attributes, tag and
-- nth-of-type; never text or values). rx and ry are the click's place inside that element, 0 to 1, null for a click in
-- a form field (only the element is kept). px is the page x as a share of the document width, py the page y in CSS px,
-- doc_h the document height. device is the tracker's viewport class. No visitor id, no IP. Kept ANALYTICS_HEAT_DAYS
-- (default 90), purged by the heat-retention job.
CREATE TABLE IF NOT EXISTS a_heat_clicks (
  id bigserial PRIMARY KEY,
  ts timestamptz NOT NULL DEFAULT now(),
  env text NOT NULL,
  path text NOT NULL,
  device text NOT NULL CHECK (device IN ('desktop', 'tablet', 'mobile')),
  selector text NOT NULL,
  rx real,
  ry real,
  px real,
  py int,
  doc_h int,
  is_test bool NOT NULL DEFAULT false,
  is_internal bool NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS a_heat_clicks_env_path_ts ON a_heat_clicks (env, path, device, ts);

CREATE INDEX IF NOT EXISTS a_heat_clicks_ts ON a_heat_clicks (ts);

-- Heatmaps: the deepest share of the document seen, one row per pageview (pv is the tracker's per-pageview id, a later
-- beacon for the same pageview keeps the larger depth). Same retention as the clicks.
CREATE TABLE IF NOT EXISTS a_heat_scroll (
  env text NOT NULL,
  pv text NOT NULL,
  ts timestamptz NOT NULL DEFAULT now(),
  path text NOT NULL,
  device text NOT NULL CHECK (device IN ('desktop', 'tablet', 'mobile')),
  depth int NOT NULL CHECK (depth BETWEEN 0 AND 100),
  is_test bool NOT NULL DEFAULT false,
  is_internal bool NOT NULL DEFAULT false,
  PRIMARY KEY (env, pv)
);

CREATE INDEX IF NOT EXISTS a_heat_scroll_env_path_ts ON a_heat_scroll (env, path, device, ts);

CREATE INDEX IF NOT EXISTS a_heat_scroll_ts ON a_heat_scroll (ts);

-- A/B tests: the variant each event's visitor was assigned, from the edge middleware's cookies, as { "<test id>": "<variant key>" }.
ALTER TABLE a_events ADD COLUMN IF NOT EXISTS ab jsonb;

-- A/B tests. variants is [{ key, label, path, weight }], the first one the control (its path is control_path). status
-- moves draft, running, then stopped or won. The goal is the site's counted leads per visitor.
CREATE TABLE IF NOT EXISTS a_ab_tests (
  id text PRIMARY KEY,
  name text NOT NULL,
  control_path text NOT NULL,
  variants jsonb NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'running', 'stopped', 'won')),
  goal text NOT NULL DEFAULT 'leads' CHECK (goal IN ('leads')),
  started_at timestamptz,
  stopped_at timestamptz,
  winner text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- No two running tests on one page.
CREATE UNIQUE INDEX IF NOT EXISTS a_ab_tests_running_path ON a_ab_tests (control_path) WHERE status = 'running';

-- ---------- Review comments ----------

-- Review comments left on the site's own pages by people signed in to /admin (core/server/review.ts). page is the path
-- as the site means it (no query, no fragment, no trailing slash); pages match case-insensitively when read. anchor is
-- where the comment points: { type: 'pin', path, xPct, yPct, text, ctx } or { type: 'text', quote, path, ctx }, at most
-- 8 KB as JSON. author is the name part of the email, author_email the email (null for imported history, which so has
-- no Delete). Resolved and deleted comments keep their row and are never returned.
CREATE TABLE IF NOT EXISTS a_review_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page text NOT NULL,
  anchor jsonb NOT NULL,
  body text NOT NULL,
  author text,
  author_email text,
  viewport_width int,
  resolved boolean NOT NULL DEFAULT false,
  resolved_at timestamptz,
  resolved_by text,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS a_review_comments_open ON a_review_comments (page, created_at) WHERE NOT resolved AND deleted_at IS NULL;

-- Review attachments, stored in this database: images (png, jpeg, gif, webp, heic) or PDF, checked by their first bytes
-- (core/server/review-files.ts), at most 10 MB each and 4 per comment. An upload arrives in parts of at most 3 MB;
-- parts_received counts them, and complete is set only when the last one is in and its bytes are a known type. A file
-- is served only when it is complete and its comment is open. comment_id stays null until a comment names the file.
CREATE TABLE IF NOT EXISTS a_review_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  comment_id uuid REFERENCES a_review_comments (id),
  filename text,
  type text,
  size int,
  parts int NOT NULL,
  parts_received int NOT NULL DEFAULT 0,
  bytes bytea,
  complete boolean NOT NULL DEFAULT false,
  uploaded_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS a_review_files_comment ON a_review_files (comment_id);

-- Page review status, one row per change. The latest row per page wins (created_at, then id).
CREATE TABLE IF NOT EXISTS a_review_status (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page text NOT NULL,
  status text NOT NULL CHECK (status IN ('draft', 'in_progress', 'approved', 'live')),
  author text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS a_review_status_page ON a_review_status (page, created_at DESC);

-- Review part 2: a page can be marked live. A site migrated before this has the older check (the default name for an inline column check), so it is replaced; running it twice is safe.
ALTER TABLE a_review_status DROP CONSTRAINT IF EXISTS a_review_status_status_check, ADD CONSTRAINT a_review_status_status_check CHECK (status IN ('draft', 'in_progress', 'approved', 'live'));

-- Client sign-off, one row per change. page is a page path, or /open-item/<slug> for an open item's tick. The latest
-- row per key wins (created_at, then id).
CREATE TABLE IF NOT EXISTS a_review_signoff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page text NOT NULL,
  approved boolean NOT NULL,
  author text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS a_review_signoff_page ON a_review_signoff (page, created_at DESC);

-- ---------- Review queue ----------

-- Pages waiting for the client's review (core/server/review-queue.ts), one open row per page. path is the page's path as
-- the site means it, matched case-insensitively by the per-PR unique index further down. branch is the page's own git branch. state:
-- waiting (queued, not on the review site yet), on_review_site, clash (left out of the review build, see clash), shipped
-- or removed. clash is { branch, with, files, reason } as JSON. head_sha is the page branch's commit in the last review
-- build. The approval is of one version: approved_head is the branch commit it was given on, so a newer commit makes it
-- an earlier version's approval. A shipped or removed row is kept, and the same path can be queued again.
CREATE TABLE IF NOT EXISTS a_review_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  path text NOT NULL,
  title text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('new', 'changed')),
  branch text NOT NULL,
  note text,
  state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'on_review_site', 'clash', 'shipped', 'removed')),
  clash jsonb,
  head_sha text,
  approved_by text,
  approved_at timestamptz,
  approved_head text,
  added_by text,
  added_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- seq breaks a tie between rows queued at the same moment, so the queue order is always insertion order.
ALTER TABLE a_review_queue ADD COLUMN IF NOT EXISTS seq bigserial;

-- The review site's last build, one row (id 1): the commit it was built from, when, the branches in it, whether its
-- deploy was confirmed ready, and a note when it was not.
CREATE TABLE IF NOT EXISTS a_review_site (
  id int PRIMARY KEY CHECK (id = 1),
  sha text,
  built_at timestamptz,
  branches jsonb NOT NULL DEFAULT '[]'::jsonb,
  deployed boolean NOT NULL DEFAULT false,
  note text
);

-- The review board (v0.18.0): one row per pull request and page. pr is null for a row queued by hand. A PR with no page
-- (site-wide, or no change under src) keeps one row with path ''. built_head is the head the review build holds.
ALTER TABLE a_review_queue ADD COLUMN IF NOT EXISTS pr int;
ALTER TABLE a_review_queue ADD COLUMN IF NOT EXISTS pages jsonb;
ALTER TABLE a_review_queue ADD COLUMN IF NOT EXISTS merged_at timestamptz;
ALTER TABLE a_review_queue ADD COLUMN IF NOT EXISTS pr_title text;
ALTER TABLE a_review_queue ADD COLUMN IF NOT EXISTS pr_url text;
ALTER TABLE a_review_queue ADD COLUMN IF NOT EXISTS pr_author text;
ALTER TABLE a_review_queue ADD COLUMN IF NOT EXISTS pr_draft boolean NOT NULL DEFAULT false;
ALTER TABLE a_review_queue ADD COLUMN IF NOT EXISTS site_wide boolean NOT NULL DEFAULT false;
ALTER TABLE a_review_queue ADD COLUMN IF NOT EXISTS reason text;
ALTER TABLE a_review_queue ADD COLUMN IF NOT EXISTS built_head text;

-- Two PRs may change the same page, so an open row is one per PR and page (a row queued by hand counts as PR 0). The
-- v0.17 index on the path alone is dropped where it exists and never created, so the migration runs again over v0.18 data.
DROP INDEX IF EXISTS a_review_queue_open_path;
CREATE UNIQUE INDEX IF NOT EXISTS a_review_queue_open_pr_path ON a_review_queue (coalesce(pr, 0), lower(path)) WHERE state NOT IN ('shipped', 'removed');

-- The build engine's facts on the one review site row: the key generation, the build lease, the step, what was built.
ALTER TABLE a_review_site ADD COLUMN IF NOT EXISTS key_gen int NOT NULL DEFAULT 0;
ALTER TABLE a_review_site ADD COLUMN IF NOT EXISTS lease_holder text;
ALTER TABLE a_review_site ADD COLUMN IF NOT EXISTS lease_until timestamptz;
ALTER TABLE a_review_site ADD COLUMN IF NOT EXISTS rerun boolean NOT NULL DEFAULT false;
ALTER TABLE a_review_site ADD COLUMN IF NOT EXISTS build_step text;
ALTER TABLE a_review_site ADD COLUMN IF NOT EXISTS build_sha text;
ALTER TABLE a_review_site ADD COLUMN IF NOT EXISTS build_prs jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE a_review_site ADD COLUMN IF NOT EXISTS last_started timestamptz;
ALTER TABLE a_review_site ADD COLUMN IF NOT EXISTS status text;
ALTER TABLE a_review_site ADD COLUMN IF NOT EXISTS status_note text;
-- main's commit when the build reset review-build onto it: a build cut short resumes only while main is still there.
ALTER TABLE a_review_site ADD COLUMN IF NOT EXISTS build_main text;

-- Review cards (v0.18.1): what changed on a page, kept per PR page (the last one before a merge survives), and the
-- commits and files of a PR at one head. current_main is main's commit of the build last confirmed current
-- (build_main belongs to whichever build ran last, so it cannot answer "behind").
CREATE TABLE IF NOT EXISTS a_review_changes (
  pr int NOT NULL,
  path text NOT NULL,
  head text NOT NULL,
  build text NOT NULL,
  result jsonb NOT NULL,
  compared_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pr, path, head, build)
);
CREATE INDEX IF NOT EXISTS a_review_changes_build ON a_review_changes (build, path, compared_at DESC);
CREATE TABLE IF NOT EXISTS a_review_pr_log (
  pr int NOT NULL,
  head text NOT NULL,
  log jsonb NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pr, head)
);
ALTER TABLE a_review_site ADD COLUMN IF NOT EXISTS current_main text;

-- GitHub webhook deliveries already handled, so a delivery sent twice is acted on once.
CREATE TABLE IF NOT EXISTS a_github_events (
  delivery text PRIMARY KEY,
  event text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

-- A comment left on the review site is marked, so the live overlay and the review overlay each show their own. A site migrated before this gets the column, and running it twice is safe.
ALTER TABLE a_review_comments ADD COLUMN IF NOT EXISTS on_review boolean NOT NULL DEFAULT false;

-- Form entries (0.22.0): what a person wrote in a form, saved by the site's own server (lead-entries.ts) and deleted by
-- the entry-retention job after 88 days. ref is the submission ID the lead event carries too (a_events.lead_ref), which is
-- how a name finds its lead. ref_shared marks an ID the site used twice: such an entry names no lead. No email address,
-- phone number or IP address is stored here.
ALTER TABLE a_events ADD COLUMN IF NOT EXISTS lead_ref text;

CREATE INDEX IF NOT EXISTS a_events_env_lead_ref ON a_events (env, lead_ref) WHERE lead_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS a_lead_entries (
  id bigserial PRIMARY KEY,
  ref text,
  ref_shared bool NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  env text NOT NULL,
  status text NOT NULL CHECK (status IN ('accepted', 'blocked_filter', 'blocked_turnstile', 'test')),
  rule text,
  form text,
  first_name text,
  last_name text,
  company text,
  message text,
  answers jsonb NOT NULL DEFAULT '[]'::jsonb,
  path text,
  deployment text,
  layout text
);

CREATE UNIQUE INDEX IF NOT EXISTS a_lead_entries_env_ref ON a_lead_entries (env, ref) WHERE ref IS NOT NULL;

CREATE INDEX IF NOT EXISTS a_lead_entries_env_created ON a_lead_entries (env, created_at);
