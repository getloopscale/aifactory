CREATE TABLE "dogfood_finding" (
	"id" serial PRIMARY KEY NOT NULL,
	"round_id" integer NOT NULL,
	"source" text NOT NULL,
	"title" text NOT NULL,
	"severity" text NOT NULL,
	"steps" text NOT NULL,
	"expected" text NOT NULL,
	"actual" text NOT NULL,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"state" text DEFAULT 'found' NOT NULL,
	"signature" text NOT NULL,
	"issue_number" integer,
	"checked_round_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dogfood_journey" (
	"id" serial PRIMARY KEY NOT NULL,
	"round_id" integer NOT NULL,
	"journey" text NOT NULL,
	"state" text DEFAULT 'planned' NOT NULL,
	"oracle" text NOT NULL,
	"observed" text,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "dogfood_round" (
	"id" serial PRIMARY KEY NOT NULL,
	"repository" text NOT NULL,
	"tag" text NOT NULL,
	"sha" text NOT NULL,
	"mode" text NOT NULL,
	"state" text DEFAULT 'running' NOT NULL,
	"skipped_tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "dogfood_finding" ADD CONSTRAINT "dogfood_finding_round_id_dogfood_round_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."dogfood_round"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dogfood_finding" ADD CONSTRAINT "dogfood_finding_checked_round_id_dogfood_round_id_fk" FOREIGN KEY ("checked_round_id") REFERENCES "public"."dogfood_round"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dogfood_journey" ADD CONSTRAINT "dogfood_journey_round_id_dogfood_round_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."dogfood_round"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dogfood_finding_round" ON "dogfood_finding" USING btree ("round_id","id");--> statement-breakpoint
CREATE INDEX "dogfood_finding_signature" ON "dogfood_finding" USING btree ("signature");--> statement-breakpoint
CREATE UNIQUE INDEX "dogfood_journey_round_journey" ON "dogfood_journey" USING btree ("round_id","journey");--> statement-breakpoint
CREATE UNIQUE INDEX "dogfood_round_repository_tag" ON "dogfood_round" USING btree ("repository","tag");--> statement-breakpoint
CREATE UNIQUE INDEX "dogfood_round_one_running" ON "dogfood_round" USING btree ("repository") WHERE "dogfood_round"."state" = 'running';