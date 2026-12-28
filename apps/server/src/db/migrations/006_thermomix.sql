CREATE TABLE IF NOT EXISTS thermomix_conversions (
  recipe_id TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  data TEXT NOT NULL,
  recipe_hash TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  profile_version TEXT NOT NULL,
  library_version TEXT NOT NULL,
  ai_provider TEXT NOT NULL,
  ai_model TEXT NOT NULL,
  edited_by_user INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (recipe_id, model)
);

CREATE TABLE IF NOT EXISTS thermomix_overrides (
  technique_id TEXT NOT NULL,
  model TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (technique_id, model)
);

CREATE TABLE IF NOT EXISTS thermomix_custom_techniques (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
