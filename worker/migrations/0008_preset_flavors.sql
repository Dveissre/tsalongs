-- Hidden pre-authored 4-char flavor texts for characters not yet globally discovered.
-- Storing flavors here does NOT insert into `discovered_chars`, so global unlock counts
-- and genuine First Discovery (始制) remain unaffected. When the first player unlocks
-- the character, the Worker uses the preset flavor directly (zero LLM flavor cost).

CREATE TABLE IF NOT EXISTS preset_flavors (
  char TEXT PRIMARY KEY,
  flavor TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0
);
