-- 4.2 "Week starts on": NULL = from region. ADD COLUMN only, so users keeps COLLATE NOCASE.
ALTER TABLE `users` ADD `week_start` TEXT DEFAULT NULL CHECK (week_start IS NULL OR week_start IN ('mon','sun'));
