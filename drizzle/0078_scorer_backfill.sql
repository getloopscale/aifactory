CREATE TABLE "scorer_backfill" (
	"id" serial PRIMARY KEY NOT NULL,
	"scorer" text NOT NULL,
	"from_at" timestamp with time zone NOT NULL,
	"to_at" timestamp with time zone NOT NULL,
	"sample" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "scorer_backfill_pending" ON "scorer_backfill" USING btree ("done_at","id");