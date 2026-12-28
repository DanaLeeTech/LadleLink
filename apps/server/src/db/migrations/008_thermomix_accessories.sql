-- Additive: seed the accessories setting only when it is missing.
-- Existing thermomix settings and all recipes are untouched (a DB backup is made before this migration).
INSERT OR IGNORE INTO settings (key, value) VALUES ('thermomix.accessories', '{}');
