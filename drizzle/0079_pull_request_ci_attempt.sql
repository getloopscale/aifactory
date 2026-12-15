CREATE TABLE "pull_request_ci_attempt" (
	"task_id" integer PRIMARY KEY NOT NULL,
	"attempted_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pull_request_ci_cooldown" (
	"repository" text PRIMARY KEY NOT NULL,
	"retry_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pull_request_ci_attempt" ADD CONSTRAINT "pull_request_ci_attempt_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;