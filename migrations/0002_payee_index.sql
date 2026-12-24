DROP INDEX `transactions_payee_date`;--> statement-breakpoint
CREATE INDEX `transactions_payee_date` ON `transactions` (`payee_id`,`deleted_at`,`date`);