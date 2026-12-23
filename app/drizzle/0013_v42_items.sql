-- v4.2 migration 0013: every planner block belongs to an item (docs/v4.2/DATA-CHANGE.md). Additive only:
-- one new column, one new item per block that has none, and that block's item_id. No other old value changes.
ALTER TABLE `items` ADD `page_id` TEXT REFERENCES pages(id) ON DELETE SET NULL;--> statement-breakpoint
-- The item's id is derived from the block's, so a second run on a copy gives the same rows (the 'blk' tail only
-- if that id is somehow taken). date/time/rrule stay empty: the block keeps the when. An imported block's label
-- can be empty or over the title limit; the block keeps it, only the item's title is fitted to the CHECK.
CREATE TABLE `_v42_block_item` AS
SELECT `block_id`, `item_id` || CASE WHEN `item_id` IN (SELECT `id` FROM `items`) THEN 'blk' ELSE '' END AS `item_id`
FROM (SELECT `id` AS `block_id`, 'itm_' || CASE WHEN substr(`id`, 1, 4) = 'blk_' THEN substr(`id`, 5) ELSE `id` END AS `item_id`
	FROM `blocks` WHERE `item_id` IS NULL);--> statement-breakpoint
CREATE UNIQUE INDEX `_v42_block_item_block` ON `_v42_block_item` (`block_id`);--> statement-breakpoint
INSERT INTO `items` (`id`, `calendar_id`, `title`, `type`, `status`, `created_at`, `updated_at`, `created_by`, `updated_by`, `deleted_at`, `deleted_batch`)
SELECT m.`item_id`, b.`calendar_id`,
	CASE WHEN length(b.`label`) = 0 THEN 'Block' ELSE substr(b.`label`, 1, 300) END,
	b.`type`, b.`status`, b.`created_at`, b.`updated_at`, b.`updated_by`, b.`updated_by`, b.`deleted_at`, b.`deleted_batch`
FROM `blocks` b JOIN `_v42_block_item` m ON m.`block_id` = b.`id`;--> statement-breakpoint
UPDATE `blocks` SET `item_id` = (SELECT m.`item_id` FROM `_v42_block_item` m WHERE m.`block_id` = `blocks`.`id`)
WHERE `item_id` IS NULL;--> statement-breakpoint
DROP TABLE `_v42_block_item`;
