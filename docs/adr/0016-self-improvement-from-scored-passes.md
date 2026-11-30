# ADR 0016: Self-improvement, judges that score finished passes and a proposal when failures repeat

Status: **proposed, 2026-11-30**. The limits in decisions 3, 6 and 7 are defaults to confirm once `trial` has
run for a few weeks.

## Context

The factory measures a delivery from outside: lead time, cost, decisions a person made, whether the checks and
the review passed (`metrics/config.ts`). None of that says how an agent worked. A builder that reads the same
file ten times, changes what the issue did not ask for, or buries its result in narration still delivers, and
its instructions stay as they are until a person reads a transcript and notices.

Reading transcripts by hand does not scale. In the 14 days before this record the factory stored 4829 builder
passes and 3502 reviewer passes. `pnpm evals:check` answers a different question: whether a change to an agent
made a fixed set of cases worse. It does not find what to change.

Warp Factories, used on 2026-11-30 with a test repository, has scorers: a judge model reads a sample of
finished runs against a rubric and answers one label from a closed list, and enough failed verdicts start a
run that proposes a change to the factory's definition. Three things in that design were weak and are not
copied: a label for "cannot tell" that scores as a pass and raises the rate, no evidence that the judge
agrees with a person, and a proposal that edits the definition directly.

## Decision

1. **A scorer judges one quality of one finished pass, from a closed list of labels.** `SCORERS` in
   `scoring/scorers.ts` holds them: `efficiency` (builder, merger), `task_compliance` (builder) and
   `verbosity` (builder, reviewer). Each has four graded labels (1, 0.75, 0.25, 0) and
   `insufficient_evidence`. A judged label under 0.5 failed.
   - Rejected: a numeric score from the judge. A number invites false precision, and two judges that mean the
     same thing give different numbers.
2. **A label that says the judge could not tell counts nowhere.** `insufficient_evidence`, and an answer that
   does not parse, are recorded with `judged` false: they are neither a pass nor a failure and stay out of the
   pass rate.
3. **Judges read a sample.** `FACTORY_SCORER_SAMPLE` is a percentage, 10 by default. Whether a scorer judges a
   pass depends only on the pass and the scorer (a hash), so every cron pass picks the same passes. A pass is
   judged once it is 30 minutes old and never after 7 days, at most 10 verdicts per cron pass.
4. **A judge is a one-round assistant with no tools and no knowledge base.** It reads text other people wrote:
   the transcript, and for `task_compliance` the issue. It is built by `oneShotAssistant` with
   `knowledge: false`, and code reads its answer. The judge runs on `FACTORY_SCORER_MODEL`, the coordinator's
   model by default, so it is not the model whose work it judges.
5. **The judge reads what the pass kept.** Its numbers (role, model, duration, tokens, cost, tool calls) and
   its stored steps, already redacted. A long pass is shown by its start and its end, with the number of steps
   left out said in between.
6. **Failures of one scorer and role lead to one proposal.** Ten failed verdicts that no proposal covers are
   due at once; three are due once the oldest waited seven days. A failure older than 30 days no longer
   counts. While the issue of the last proposal for the same scorer and role is open, nothing new is proposed
   for it.
7. **A proposal is an issue on the factory's own repository, never an edit.** It lists the verdicts, names
   where the agent's instructions are and asks for a `Regressions addressed` section in the pull request. It
   is labelled `factory`, `self-improvement` and `priority:4` and filed once per signature
   (`self-improve:<scorer>:<role>:<oldest verdict>`, through `fileOnce`). The work then goes through the
   factory like any issue. A change to an agent's instructions is agent configuration, so the factory hands it
   over as a draft pull request and the owner runs `pnpm evals:check` before merging.
   - Rejected: the judge or a second agent editing the prompts directly. The gate for a change to an agent is
     the evaluation suite read by a person, and self-improvement must not be a way around it.
8. **What a judge wrote about another repository stays in the panel.** The issue is on the factory's
   repository, and a judge's reason may quote the code it read. A verdict of a task of another repository is
   listed with its label only. What is listed goes through `plain()` and `redactSecrets`.
9. **It has a mode**, `FACTORY_SELF_IMPROVEMENT_MODE`: `off`, `trial` (the default: the judges run, every
   verdict and proposal is recorded, no issue is filed) or `auto`.
10. **Nothing under `scoring/` merges or opens a pull request**, and `merges-nothing.test.ts` fails if a file
    there does.

## Consequences

- The panel has a Self-improvement page: the pass rate of each scorer and role over 30 days, the failed
  verdicts with what the judge saw, and the proposals.
- A verdict costs a model call. Measured on 2026-11-30 with `openrouter/openai/gpt-4.1-mini` on 19 real
  passes: about two seconds and between 0.001 and 0.005 USD each.
- The judge's agreement with a person is not measured yet. On those 19 passes it failed none; on a fabricated
  pass that looped and narrated it answered `severely_wasteful` and `severely_verbose`. Until verdicts are
  compared with a person's reading, the pass rate is a signal to read, not a gate, which is why `trial` is the
  default and why a proposal ends at a person.
- A scorer can be gamed by instructions written to please it. The evaluation suite is the counterweight: a
  change that raises a scorer's rate and makes the cases worse does not merge.

## Settings and past passes (#1101)

The owner sets the mode, and each scorer's sample and judge's model, on the page. Those are stored in `setting` and
go over the environment variables. A rubric stays out of the page on purpose: it is agent configuration and changes
only with `pnpm evals:check`.

The owner may also ask for the passes of a period to be judged with one scorer. The page shows what the request adds
and an estimated cost first, and the cron takes it at the same pace as the sample, so a large request cannot spend
more in an hour than the cron already may.

## Not decided

- Scorers for code quality and for following a stage's procedure, which need the diff and the stage rules as
  evidence.
- Calibration: a set of passes a person labelled, and the judge's agreement with it.
- Scoring planner, security and lens passes, which keep no transcript of their own.
