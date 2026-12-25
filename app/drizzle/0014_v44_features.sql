-- 4.4 Settings › Features (ADD COLUMN only; no table rebuild, so users keeps COLLATE NOCASE).
-- NULL means an existing account: all 4 features stay ON on update day.
ALTER TABLE `users` ADD `features_json` TEXT DEFAULT NULL CHECK (features_json IS NULL OR json_valid(features_json));
