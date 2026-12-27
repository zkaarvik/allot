-- Changes to rules can't be undone without their table. What else moved with one, such as a merged category's history, still can.
UPDATE `activity_log` SET `undoable` = 0 WHERE `action` LIKE 'rule.%';
--> statement-breakpoint
UPDATE `activity_log` SET `undo` = json_set(`undo`, '$.changes', (
	SELECT json_group_array(json(`value`)) FROM (
		SELECT `value` FROM json_each(`undo`, '$.changes') WHERE `value` ->> '$.table' <> 'payee_rules' ORDER BY `key`
	)
)) WHERE `action` = 'category.delete' AND instr(`undo`, '"payee_rules"') > 0;
--> statement-breakpoint
DROP TABLE `payee_rules`;
