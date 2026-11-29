CREATE INDEX IF NOT EXISTS "agent_run_task_id_id" ON "agent_run" USING btree ("task_id","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "decision_task_id_id" ON "decision" USING btree ("task_id","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "evidence_task_id_id" ON "evidence" USING btree ("task_id","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "question_task_id_id" ON "question" USING btree ("task_id","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "review_task_id_id" ON "review" USING btree ("task_id","id");