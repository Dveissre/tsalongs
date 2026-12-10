-- Hidden connectivity guarantee recipes (8,105/8,105 reachability from Five Elements).
-- Entries in preset_recipes are NOT pre-unlocked in discovered_chars:
-- when the first player triggers a preset pair, the Worker promotes it into `recipes`
-- and awards genuine global First Discovery (始制) and 4-char flavor text.

CREATE TABLE IF NOT EXISTS preset_recipes (
  pair_key TEXT PRIMARY KEY,
  char_a TEXT NOT NULL,
  char_b TEXT NOT NULL,
  result_char TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_preset_recipes_result_char ON preset_recipes(result_char);
