-- Dynamic runtime configuration overrides editable from Admin panel
-- without redeploying the Worker. NULL columns fall back to wrangler.toml vars.

CREATE TABLE IF NOT EXISTS runtime_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  daily_llm_cap INTEGER,
  ip_rate_limit_max INTEGER,
  updated_at INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO runtime_config (id, daily_llm_cap, ip_rate_limit_max, updated_at)
VALUES (1, NULL, NULL, 0);
