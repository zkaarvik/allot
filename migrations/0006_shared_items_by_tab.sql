DROP INDEX `shared_items_pair_tab`;--> statement-breakpoint
CREATE INDEX `shared_items_tab_pair` ON `shared_items` (`tab_id`,`sharing_pair_id`);