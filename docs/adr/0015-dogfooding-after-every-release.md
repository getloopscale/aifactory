# ADR 0015: Dogfooding, a team of agents that uses every release as a customer would

Status: **proposed, 2026-11-29**. The owner decided the same day that it runs against a staging instance
(decision 3). The limits in decisions 6 and 7 are defaults to confirm.

## Context

The factory checks a change before it merges: the repository's checks, a review of the diff, a security
review, the lenses, and `pnpm evals:check` for a change to an agent. Each of these reads one delivery. None of
them uses the product after it is published.

What a review cannot see is the effect of a change on the rest of the system. On 2026-11-29 two such bugs
reached production and were found by using the factory, not by reading a diff: a held integration that an
auto-merge went around (#1073) and a fetch that stopped working after an unrelated fix (#1072). The factory
also develops only its own repository and one playground, so a customer with another layout, another CI or
another language meets paths nobody here has walked.

The owner wants this to be continuous: a release is published, a team uses the whole system as an end user,
and what it finds becomes an issue.

## Decision

1. **Dogfooding is a round that starts when a release is published.** It is not a step of a task and it gates
   no release: the release it tests is already out. A round belongs to one released version.
   - Rejected: a gate before the release. A round takes longer than a release should wait, and its findings are
     about the system, so blocking the one change that happened to be released last would blame the wrong
     work.
2. **A review reads a delivery, and dogfooding uses the product.** The review answers whether one change is
   correct, before the merge, from the diff. Dogfooding answers whether the published system works for the
   person using it, through the interface that person uses (the panel in a browser, a GitHub issue, a label, a
   comment), and never by reading the code. A dogfooding agent that opens a source file to decide what to
   expect has stopped being a user.
3. **It runs against a staging instance, never production.** Staging is a second deployment of the factory
   with its own database, its own GitHub App installed only on test repositories in an account or
   organization kept for this, and its own sandbox account or quota. It is deployed from the released commit
   before a round starts.
   - Rejected: production with test repositories. An agent exploring the panel can stop a line, cancel a task
     or fill the queue, and real tasks would wait behind it.
4. **The test repositories differ from the factory's own.** At least three are kept, each with a layout the
   factory does not have at home: a monorepo that publishes with changesets, a repository in a language other
   than TypeScript, and one whose integration branch requires status checks from a CI that is slow. They are
   reset to a known commit before a round.
5. **A round has two parts, in this order.**
   - **Journeys.** A fixed list of what an end user does (install the App and enable a repository, label an
     issue and get a pull request, answer a question the builder asked, send work back, approve work that was
     handed over, release, read why a task failed). Every journey runs in every round and ends with an oracle
     written before it runs: what the user must see. This is the regression signal.
   - **Exploration.** Agents with one role each (a first-time user, a user in a hurry, a user who tries to
     break things) spend a time budget on what the release changed and on what the journeys do not cover.
6. **A finding becomes an issue only after it is reproduced.** A second pass, by an agent that did not make the
   finding, repeats the steps on a clean state. A finding that does not reproduce stays on the board as
   `not reproduced` and files nothing. One that reproduces is searched for among the open issues, and
   only a new one is filed, through `fileOnce`, with the steps, what was expected, what happened and the
   evidence (a screenshot, the network answer, the task's stage history).
7. **A round files at most five issues**, the most severe first. The rest wait on the board for the owner. The
   issues go to the factory's own repository with the labels `dogfood` and `bug`, and get `factory` only when
   the mode is `auto`.
   - Why a limit: issues opened by agents in bulk are noise for the factory and look like abuse to GitHub. The
     organization was flagged as spam on 2026-11-29, after a day of high automated activity.
8. **The round checks its own past findings.** For each issue an earlier round filed that a release has since
   closed, the round repeats the steps and records whether the problem is gone. One that is still there
   reopens the issue with the new evidence.
9. **It has a board of its own in the panel**, apart from the tasks' board. Its columns are the states of a
   journey or a finding: `planned`, `running`, `passed`, `found`, `not reproduced`, `reproduced`, `filed`,
   `verified in a later release`. A round's page shows the version, the journeys with their result and the
   findings with their evidence.
10. **The agents get what an end user has, and nothing the user lacks.** Each runs in a sandbox built by
    `createIsolatedSandbox` with a browser, allowed to reach only the staging panel and GitHub. They hold a
    staging owner session and the staging App's reach over the test repositories. They get no production
    credential, no shell on the staging host and no database access: a state a user cannot reach through the
    interface is not a finding.
11. **It merges nothing and releases nothing.** Its only writes outside staging are the issues of decision 7 and
    the reopening of decision 8. A test fails if a file of the dogfooding area calls a merge, as for the
    coordinator and the improver.
12. **It has a mode**, `FACTORY_DOGFOOD_MODE`: `off`, `trial` (the default: run the round and fill the board,
    file nothing) or `auto`.

## Consequences

- A staging deployment has to exist before anything else: a second database, a second App, an account for the
  test repositories and a deploy of a chosen commit. That is infrastructure work, with a monthly cost for the
  host and the sandboxes that has not been estimated.
- The journeys are a product specification the factory did not have in one place. Each new feature the owner
  can see adds or changes a journey, and a pull request that changes a journey's oracle is read by a person.
- A round spends agent and sandbox time on every release. With the release train in `auto` there can be
  several releases a day, so a round is skipped when the previous one is still running, and the skipped
  version is named on the next round.
- Findings are symptoms. The issue says what the user saw, and finding the cause stays with the task that
  fixes it.
- What staging does not have, dogfooding cannot find: production's data volume, its long-lived tasks and the
  owner's real repositories. Monitoring of production remains a separate need.
- The limit of five issues means a bad release shows up as a full board before it shows up as issues, so the
  board's count belongs in the inbox.

## Not decided

- Where staging is hosted and under which account.
- Whether a round with a failed journey should hold the release train until a person looks. Decision 1 says it
  gates nothing; a train that keeps releasing on top of a broken journey may be a reason to revisit it.
- The time budget of the exploration and the number of agents in it.
