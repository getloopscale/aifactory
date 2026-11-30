CREATE TABLE "improvement_proposal" (
	"id" serial PRIMARY KEY NOT NULL,
	"scorer" text NOT NULL,
	"role" text NOT NULL,
	"mode" text NOT NULL,
	"outcome" text NOT NULL,
	"reason" text NOT NULL,
	"signature" text NOT NULL,
	"issue_number" integer,
	"verdict_ids" jsonb NOT NULL,
	"pass_rate" real,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scorer_verdict" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" integer NOT NULL,
	"task_id" integer NOT NULL,
	"scorer" text NOT NULL,
	"role" text NOT NULL,
	"outcome" text NOT NULL,
	"label" text,
	"score" real,
	"judged" boolean NOT NULL,
	"failed" boolean NOT NULL,
	"reason" text NOT NULL,
	"cause" text,
	"judge_model" text NOT NULL,
	"cost_usd" real,
	"proposal_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "scorer_verdict" ADD CONSTRAINT "scorer_verdict_run_id_agent_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorer_verdict" ADD CONSTRAINT "scorer_verdict_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "improvement_proposal_scorer_role" ON "improvement_proposal" USING btree ("scorer","role","id");--> statement-breakpoint
CREATE UNIQUE INDEX "scorer_verdict_run_scorer" ON "scorer_verdict" USING btree ("run_id","scorer");--> statement-breakpoint
CREATE INDEX "scorer_verdict_scorer_role" ON "scorer_verdict" USING btree ("scorer","role","id");