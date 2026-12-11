-- Performance indexes for recent-order & daily queries, plus a single-row
-- `global_counters` summary table to eliminate high-frequency full-table COUNT(*) scans
-- (especially against the 11k+ row `preset_recipes` table).

CREATE INDEX IF NOT EXISTS idx_recipes_created_at
  ON recipes(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_discovered_chars_discovered_at
  ON discovered_chars(discovered_at DESC);

CREATE TABLE IF NOT EXISTS global_counters (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  total_discovered INTEGER NOT NULL DEFAULT 5,
  total_recipes INTEGER NOT NULL DEFAULT 0,
  total_null_recipes INTEGER NOT NULL DEFAULT 0,
  total_presets INTEGER NOT NULL DEFAULT 0,
  total_preset_flavors INTEGER NOT NULL DEFAULT 0,
  l1_discovered INTEGER NOT NULL DEFAULT -1,
  l2_discovered INTEGER NOT NULL DEFAULT 0,
  l3_discovered INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

INSERT INTO global_counters (
  id,
  total_discovered,
  total_recipes,
  total_null_recipes,
  total_presets,
  total_preset_flavors,
  l1_discovered,
  l2_discovered,
  l3_discovered,
  updated_at
)
VALUES (
  1,
  (SELECT COUNT(*) FROM discovered_chars),
  (SELECT COUNT(*) FROM recipes),
  (SELECT COUNT(*) FROM recipes WHERE result_char IS NULL),
  (SELECT COUNT(*) FROM preset_recipes),
  (SELECT COUNT(*) FROM preset_flavors),
  -1,
  0,
  0,
  0
)
ON CONFLICT(id) DO UPDATE SET
  total_discovered = excluded.total_discovered,
  total_recipes = excluded.total_recipes,
  total_null_recipes = excluded.total_null_recipes,
  total_presets = excluded.total_presets,
  total_preset_flavors = excluded.total_preset_flavors,
  l1_discovered = -1,
  l2_discovered = 0,
  l3_discovered = 0,
  updated_at = excluded.updated_at;
