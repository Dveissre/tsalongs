-- Initial schema for 沮诵 (TSALONGS) on Cloudflare D1 (SQLite)

CREATE TABLE IF NOT EXISTS recipes (
  pair_key TEXT PRIMARY KEY,
  char_a TEXT NOT NULL,
  char_b TEXT NOT NULL,
  result_char TEXT,
  reason TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_recipes_result_char ON recipes(result_char);

CREATE TABLE IF NOT EXISTS discovered_chars (
  char TEXT PRIMARY KEY,
  first_pair_key TEXT,
  flavor TEXT NOT NULL DEFAULT '',
  discovered_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_usage (
  day TEXT PRIMARY KEY,
  llm_calls INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ip_rate_limits (
  ip_hash TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  miss_count INTEGER NOT NULL DEFAULT 0
);

-- Seed starter Five-Elements (五行) characters with initial 4-char flavor texts
INSERT OR IGNORE INTO discovered_chars (char, first_pair_key, flavor, discovered_at) VALUES
  ('金', NULL, '百炼成器', 0),
  ('木', NULL, '枝向长风', 0),
  ('水', NULL, '润物无声', 0),
  ('火', NULL, '薪尽火传', 0),
  ('土', NULL, '厚德载物', 0);
