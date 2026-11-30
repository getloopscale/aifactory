ALTER TABLE "agent_message" ADD COLUMN "claimed_by_job" text;--> statement-breakpoint
ALTER TABLE "code_session" ADD COLUMN "turn_job_id" text;--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "run_job_id" text;--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "run_job_ended_at" timestamp with time zone;