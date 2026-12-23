CREATE TABLE `backups` (
	`name` text PRIMARY KEY NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`clean` integer,
	`rows` integer,
	`bytes` integer,
	`error` text
);
