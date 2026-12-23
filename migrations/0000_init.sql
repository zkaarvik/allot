CREATE TABLE `account_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`connection_account_id` text NOT NULL,
	`active_from` text NOT NULL,
	`active_to` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`connection_account_id`) REFERENCES `connection_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `account_sources_account` ON `account_sources` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `account_sources_one_active` ON `account_sources` (`account_id`) WHERE "account_sources"."active_to" IS NULL;--> statement-breakpoint
CREATE INDEX `account_sources_connection_account` ON `account_sources` (`connection_account_id`);--> statement-breakpoint
CREATE TABLE `account_totals` (
	`account_id` text PRIMARY KEY NOT NULL,
	`balance` integer NOT NULL,
	`cleared_balance` integer NOT NULL,
	`to_approve` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`plan_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`on_budget` integer NOT NULL,
	`closed` integer DEFAULT false NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`last_reconciled_at` integer,
	`last_reconciled_balance` integer,
	`ynab_id` text,
	`csv_mapping` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `accounts_plan` ON `accounts` (`plan_id`,`id`);--> statement-breakpoint
CREATE TABLE `activity_log` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`plan_id` text,
	`actor_user_id` text,
	`at` integer NOT NULL,
	`action` text NOT NULL,
	`summary` text NOT NULL,
	`undo` text,
	`undoable` integer DEFAULT false NOT NULL,
	`undone_by` text,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `activity_plan_at` ON `activity_log` (`plan_id`,`at`);--> statement-breakpoint
CREATE TABLE `assignments` (
	`plan_id` text NOT NULL,
	`month` text NOT NULL,
	`category_id` text NOT NULL,
	`amount` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	PRIMARY KEY(`plan_id`, `month`, `category_id`),
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `categories` (
	`id` text PRIMARY KEY NOT NULL,
	`plan_id` text NOT NULL,
	`group_id` text NOT NULL,
	`name` text NOT NULL,
	`role` text DEFAULT 'spending' NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`deleted_at` integer,
	`monthly_target` integer,
	`ynab_id` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`group_id`) REFERENCES `category_groups`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `category_groups` (
	`id` text PRIMARY KEY NOT NULL,
	`plan_id` text NOT NULL,
	`name` text NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`deleted_at` integer,
	`system` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `category_months` (
	`plan_id` text NOT NULL,
	`month` text NOT NULL,
	`category_id` text NOT NULL,
	`assigned` integer NOT NULL,
	`activity` integer NOT NULL,
	`available` integer NOT NULL,
	`overspent` integer NOT NULL,
	PRIMARY KEY(`plan_id`, `month`, `category_id`),
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `connection_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`provider_account_id` text NOT NULL,
	`name` text NOT NULL,
	`mask` text,
	`type` text,
	`subtype` text,
	`currency` text,
	`balance_current` integer,
	`balance_available` integer,
	`balance_at` integer,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `connections`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `connection_accounts_provider` ON `connection_accounts` (`connection_id`,`provider_account_id`);--> statement-breakpoint
CREATE TABLE `connections` (
	`id` text PRIMARY KEY NOT NULL,
	`plan_id` text NOT NULL,
	`provider` text NOT NULL,
	`provider_item_id` text NOT NULL,
	`institution_id` text,
	`institution_name` text NOT NULL,
	`access_token_enc` text,
	`cursor` text,
	`status` text DEFAULT 'ok' NOT NULL,
	`status_detail` text,
	`last_synced_at` integer,
	`last_attempt_at` integer,
	`new_accounts_at` integer,
	`removed_at` integer,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `connections_provider_item` ON `connections` (`provider`,`provider_item_id`);--> statement-breakpoint
CREATE INDEX `connections_plan` ON `connections` (`plan_id`);--> statement-breakpoint
CREATE TABLE `households` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`bank_country` text DEFAULT 'CA' NOT NULL,
	`time_zone` text DEFAULT 'America/Vancouver' NOT NULL,
	`import_daily_limit` integer DEFAULT true NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `idempotency_keys` (
	`user_id` text NOT NULL,
	`key` text NOT NULL,
	`response` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `key`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `import_usage` (
	`day` text PRIMARY KEY NOT NULL,
	`rows_written` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `month_notes` (
	`plan_id` text NOT NULL,
	`month` text NOT NULL,
	`notes` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	PRIMARY KEY(`plan_id`, `month`),
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `payee_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`plan_id` text NOT NULL,
	`match` text NOT NULL,
	`pattern` text NOT NULL,
	`payee_id` text,
	`category_id` text,
	`shared` integer DEFAULT false NOT NULL,
	`share_bps` integer,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`payee_id`) REFERENCES `payees`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payee_rules_plan_pattern` ON `payee_rules` (`plan_id`,`match`,`pattern`);--> statement-breakpoint
CREATE TABLE `payees` (
	`id` text PRIMARY KEY NOT NULL,
	`plan_id` text NOT NULL,
	`name` text NOT NULL,
	`ynab_id` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payees_plan_name` ON `payees` (`plan_id`,`name`);--> statement-breakpoint
CREATE TABLE `plan_months` (
	`plan_id` text NOT NULL,
	`month` text NOT NULL,
	`income` integer NOT NULL,
	`uncategorised` integer NOT NULL,
	`uncategorised_available` integer NOT NULL,
	`uncategorised_count` integer DEFAULT 0 NOT NULL,
	`assigned` integer NOT NULL,
	`overspent_in` integer NOT NULL,
	`funds_to_date` integer NOT NULL,
	PRIMARY KEY(`plan_id`, `month`),
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `plan_revisions` (
	`plan_id` text NOT NULL,
	`revision` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	PRIMARY KEY(`plan_id`, `revision`),
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `plans` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`name` text NOT NULL,
	`person_name` text NOT NULL,
	`currency` text DEFAULT 'CAD' NOT NULL,
	`settlement_account_id` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`settlement_account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `scheduled_transaction_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`scheduled_id` text NOT NULL,
	`plan_id` text NOT NULL,
	`category_id` text,
	`amount` integer NOT NULL,
	`memo` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`scheduled_id`) REFERENCES `scheduled_transactions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `scheduled_lines_scheduled` ON `scheduled_transaction_lines` (`scheduled_id`);--> statement-breakpoint
CREATE TABLE `scheduled_transactions` (
	`id` text PRIMARY KEY NOT NULL,
	`plan_id` text NOT NULL,
	`account_id` text NOT NULL,
	`transfer_account_id` text,
	`frequency` text NOT NULL,
	`first_date` text NOT NULL,
	`next_date` text NOT NULL,
	`amount` integer NOT NULL,
	`payee_id` text,
	`memo` text,
	`ynab_id` text,
	`deleted_at` integer,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`transfer_account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`payee_id`) REFERENCES `payees`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `scheduled_plan_next_date` ON `scheduled_transactions` (`plan_id`,`next_date`);--> statement-breakpoint
CREATE TABLE `settlement_legs` (
	`settlement_id` text NOT NULL,
	`plan_id` text NOT NULL,
	`transaction_id` text NOT NULL,
	`account_id` text NOT NULL,
	`amount` integer NOT NULL,
	PRIMARY KEY(`settlement_id`, `plan_id`),
	FOREIGN KEY (`settlement_id`) REFERENCES `settlements`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `settlement_legs_transaction` ON `settlement_legs` (`transaction_id`);--> statement-breakpoint
CREATE TABLE `settlements` (
	`id` text PRIMARY KEY NOT NULL,
	`tab_id` text NOT NULL,
	`attempt` integer NOT NULL,
	`status` text DEFAULT 'done' NOT NULL,
	`snapshot` text NOT NULL,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`tab_id`) REFERENCES `tabs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `settlements_tab_attempt` ON `settlements` (`tab_id`,`attempt`);--> statement-breakpoint
CREATE TABLE `shared_categories` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`name` text NOT NULL,
	`archived` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shared_categories_household_name` ON `shared_categories` (`household_id`,`name`);--> statement-breakpoint
CREATE TABLE `shared_category_mappings` (
	`plan_id` text NOT NULL,
	`kind` text NOT NULL,
	`category_id` text NOT NULL,
	`shared_category_id` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	PRIMARY KEY(`plan_id`, `kind`, `category_id`, `shared_category_id`),
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`shared_category_id`) REFERENCES `shared_categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shared_mappings_import` ON `shared_category_mappings` (`plan_id`,`category_id`) WHERE kind = 'import';--> statement-breakpoint
CREATE UNIQUE INDEX `shared_mappings_settlement` ON `shared_category_mappings` (`plan_id`,`shared_category_id`) WHERE kind = 'settlement';--> statement-breakpoint
CREATE TABLE `shared_items` (
	`id` text PRIMARY KEY NOT NULL,
	`sharing_pair_id` text NOT NULL,
	`line_id` text NOT NULL,
	`payer_plan_id` text NOT NULL,
	`date` text NOT NULL,
	`description` text NOT NULL,
	`original_amount` integer NOT NULL,
	`shared_amount` integer NOT NULL,
	`payer_share_bps` integer NOT NULL,
	`shared_category_id` text,
	`tab_id` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`sharing_pair_id`) REFERENCES `sharing_pairs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`line_id`) REFERENCES `transaction_lines`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`payer_plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`shared_category_id`) REFERENCES `shared_categories`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tab_id`) REFERENCES `tabs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shared_items_line` ON `shared_items` (`line_id`);--> statement-breakpoint
CREATE INDEX `shared_items_pair_tab` ON `shared_items` (`sharing_pair_id`,`tab_id`);--> statement-breakpoint
CREATE TABLE `sharing_pairs` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`plan_a_id` text NOT NULL,
	`plan_b_id` text NOT NULL,
	`usual_split_plan_id` text,
	`usual_split_bps` integer DEFAULT 5000 NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`plan_a_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`plan_b_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`usual_split_plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sharing_pairs_plans` ON `sharing_pairs` (`plan_a_id`,`plan_b_id`);--> statement-breakpoint
CREATE TABLE `tabs` (
	`id` text PRIMARY KEY NOT NULL,
	`sharing_pair_id` text NOT NULL,
	`name` text NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`closed_at` integer,
	`closed_by` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`sharing_pair_id`) REFERENCES `sharing_pairs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`closed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `tabs_pair` ON `tabs` (`sharing_pair_id`,`status`);--> statement-breakpoint
CREATE TABLE `transaction_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`transaction_id` text NOT NULL,
	`plan_id` text NOT NULL,
	`category_id` text,
	`amount` integer NOT NULL,
	`memo` text,
	`month` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `lines_plan_category_month` ON `transaction_lines` (`plan_id`,`category_id`,`month`);--> statement-breakpoint
CREATE INDEX `lines_plan_month` ON `transaction_lines` (`plan_id`,`month`);--> statement-breakpoint
CREATE INDEX `lines_transaction` ON `transaction_lines` (`transaction_id`);--> statement-breakpoint
CREATE TABLE `transactions` (
	`id` text PRIMARY KEY NOT NULL,
	`plan_id` text NOT NULL,
	`account_id` text NOT NULL,
	`date` text NOT NULL,
	`amount` integer NOT NULL,
	`payee_id` text,
	`payee_raw` text,
	`memo` text,
	`status` text DEFAULT 'posted' NOT NULL,
	`cleared` text DEFAULT 'uncleared' NOT NULL,
	`needs_review` integer DEFAULT false NOT NULL,
	`transfer_transaction_id` text,
	`scheduled_id` text,
	`source` text DEFAULT 'manual' NOT NULL,
	`external_id` text,
	`pending_external_id` text,
	`connection_account_id` text,
	`vanished_at` integer,
	`deleted_at` integer,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`payee_id`) REFERENCES `payees`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`connection_account_id`) REFERENCES `connection_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `transactions_account_date` ON `transactions` (`account_id`,`date`);--> statement-breakpoint
CREATE INDEX `transactions_plan_date` ON `transactions` (`plan_id`,`date`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `transactions_dedup` ON `transactions` (`account_id`,`source`,`external_id`) WHERE "transactions"."external_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `transactions_to_approve` ON `transactions` (`plan_id`,`date`,`id`) WHERE "transactions"."needs_review" = 1 AND "transactions"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX `transactions_payee_date` ON `transactions` (`payee_id`,`date`);--> statement-breakpoint
CREATE INDEX `transactions_vanished` ON `transactions` (`plan_id`,`account_id`) WHERE "transactions"."vanished_at" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`household_id` text NOT NULL,
	`email` text NOT NULL,
	`name` text NOT NULL,
	`default_plan_id` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`default_plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`);--> statement-breakpoint
CREATE TABLE `webhook_events` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`provider_item_id` text,
	`code` text NOT NULL,
	`body_hash` text NOT NULL,
	`received_at` integer NOT NULL,
	`processed_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `webhook_events_body` ON `webhook_events` (`provider`,`body_hash`);--> statement-breakpoint
CREATE TABLE `ynab_imports` (
	`plan_id` text PRIMARY KEY NOT NULL,
	`ynab_plan_name` text NOT NULL,
	`imported_at` integer NOT NULL,
	`imported_by` text NOT NULL,
	`figures` text NOT NULL,
	`ynab_plan_id` text,
	`last_update_at` integer,
	`stamps` text DEFAULT '[]' NOT NULL,
	`accepted_at` integer,
	`accepted_by` text,
	`cut_over_date` text,
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`imported_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`accepted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `ynab_uploads` (
	`plan_id` text PRIMARY KEY NOT NULL,
	`upload_id` text NOT NULL,
	`ynab_plan_name` text NOT NULL,
	`ynab_plan_id` text,
	`position` integer DEFAULT 0 NOT NULL,
	`total` integer NOT NULL,
	`started_at` integer NOT NULL,
	`started_by` text NOT NULL,
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`started_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
