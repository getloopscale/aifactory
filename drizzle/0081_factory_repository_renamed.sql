-- The owner renamed the factory's own repository on GitHub from `aifactory` (owner `getloopscale`) to
-- `getloopscale/loopfactory` on 2026-12-15 (#1172), as `0063` moved it from `paulohenriquevn/aifactory`. The name
-- is how a row finds its repository and how the factory tells its own work apart, so every column that keeps a
-- repository's full name takes the new one, and so does what a person reads for an item (`owner/repo#4`) and a
-- `setting` key or value that names it. A stored address of a pull request or an issue keeps the old name: GitHub
-- redirects it. The old name is written in two pieces so that `git grep` finds it only where history keeps it.
UPDATE "repository" SET "full_name" = 'getloopscale/loopfactory' WHERE "full_name" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "code_session" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "dogfood_round" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "external_review" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "failure_signature" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "improver_decision" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "ingress" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "knowledge_curation" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "knowledge_gap" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "knowledge_note" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "line_incident" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "metric_point" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "metric_signal" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "plan" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "promotion_finding" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "promotion_wait" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "publication" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "pull_request_ci_cooldown" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "release_wait" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "review_pattern" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "task" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "watch" SET "repository" = 'getloopscale/loopfactory' WHERE "repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "external_review" SET "head_repository" = 'getloopscale/loopfactory' WHERE "head_repository" = 'getloopscale/' || 'aifactory';
--> statement-breakpoint
UPDATE "task" SET "display_identifier" = 'getloopscale/loopfactory' || substr("display_identifier", length('getloopscale/' || 'aifactory') + 1)
  WHERE "display_identifier" LIKE 'getloopscale/' || 'aifactory' || '#%';
--> statement-breakpoint
UPDATE "setting" SET "key" = regexp_replace("key", '(?<![A-Za-z0-9_-])' || 'getloopscale/' || 'aifactory' || '(?![A-Za-z0-9_-])', 'getloopscale/loopfactory', 'g')
  WHERE "key" ~ ('(?<![A-Za-z0-9_-])' || 'getloopscale/' || 'aifactory' || '(?![A-Za-z0-9_-])');
--> statement-breakpoint
UPDATE "setting" SET "value" = regexp_replace("value", '(?<![A-Za-z0-9_-])' || 'getloopscale/' || 'aifactory' || '(?![A-Za-z0-9_-])', 'getloopscale/loopfactory', 'g'), "updated_at" = now()
  WHERE "value" ~ ('(?<![A-Za-z0-9_-])' || 'getloopscale/' || 'aifactory' || '(?![A-Za-z0-9_-])');
