CREATE TABLE "dogfood_shot" (
	"id" serial PRIMARY KEY NOT NULL,
	"round_id" integer NOT NULL,
	"pass" text NOT NULL,
	"name" text NOT NULL,
	"png" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dogfood_shot" ADD CONSTRAINT "dogfood_shot_round_id_dogfood_round_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."dogfood_round"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dogfood_shot_round" ON "dogfood_shot" USING btree ("round_id","id");