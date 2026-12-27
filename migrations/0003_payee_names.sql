CREATE TABLE `payee_names` (
	`plan_id` text NOT NULL,
	`bank_name` text NOT NULL,
	`payee_id` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	PRIMARY KEY(`plan_id`, `bank_name`),
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`payee_id`) REFERENCES `payees`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `payee_names_payee` ON `payee_names` (`payee_id`);--> statement-breakpoint
-- The payees that rules gave the bank's names. A rule for a whole name comes before one for part of the text.
INSERT OR IGNORE INTO `payee_names` (`plan_id`, `bank_name`, `payee_id`, `created_at`, `updated_at`)
SELECT `plan_id`, `pattern`, `payee_id`, `created_at`, `updated_at` FROM `payee_rules`
WHERE `payee_id` IS NOT NULL AND `match` IN ('exact', 'contains')
	AND `pattern` NOT IN ('interac e-transfer sent', 'interac e-transfer received', 'payment received', 'payment', 'bill payment', 'purchase', 'transfer', 'cheque', 'check', 'deposit', 'mobile deposit', 'direct deposit', 'withdrawal', 'atm withdrawal', 'abm withdrawal', 'cash withdrawal', 'debit memo', 'credit memo', 'sq', 'tst', 'sp', 'pp', 'paypal')
ORDER BY `match` = 'exact' DESC, `updated_at` DESC;
