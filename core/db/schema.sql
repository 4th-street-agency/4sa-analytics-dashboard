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
