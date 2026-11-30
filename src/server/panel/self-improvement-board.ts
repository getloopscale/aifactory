import { desc, eq, gte } from 'drizzle-orm'

import type {
  ImprovementProposalView,
  ScorerRateView,
  ScorerVerdictView,
  SelfImprovementBoard,
} from '../../shared/panel'
import type { Database } from '../db'
import { improvementProposal, scorerVerdict, task } from '../db/schema'
import { FAILURES_DUE } from '../scoring/decide'
import { RATE_WINDOW_MS } from '../scoring/facts'
import { SCORERS, scorerOf } from '../scoring/scorers'

const titleOf = (scorer: string) => scorerOf(scorer)?.title ?? scorer

type Counted = Pick<
  typeof scorerVerdict.$inferSelect,
  'scorer' | 'role' | 'judged' | 'failed' | 'proposalId'
>

/** One row per scorer and role it judges, in the scorers' own order, with zeros where nothing was judged. */
export function ratesOf(verdicts: readonly Counted[]): ScorerRateView[] {
  return SCORERS.flatMap((scorer) =>
    scorer.roles.map((role): ScorerRateView => {
      const own = verdicts.filter((v) => v.scorer === scorer.key && v.role === role)
      const judged = own.filter((v) => v.judged)
      const failed = judged.filter((v) => v.failed)
      return {
        scorer: scorer.key,
        title: scorer.title,
        role,
        judged: judged.length,
        passed: judged.length - failed.length,
        failed: failed.length,
        unclear: own.length - judged.length,
        waiting: failed.filter((v) => v.proposalId === null).length,
      }
    }),
  )
}

/**
 * The self-improvement page (#1098, #1100): the verdicts of the last 30 days counted by scorer and role, the
 * newest failed ones and the newest proposals. It reads and changes nothing.
 */
export async function selfImprovementBoard(
  db: Database,
  set: Pick<SelfImprovementBoard, 'mode' | 'sample' | 'judgeModel' | 'repository'>,
  now: Date = new Date(),
  limit = 60,
): Promise<SelfImprovementBoard> {
  const recent = await db
    .select({
      scorer: scorerVerdict.scorer,
      role: scorerVerdict.role,
      judged: scorerVerdict.judged,
      failed: scorerVerdict.failed,
      proposalId: scorerVerdict.proposalId,
    })
    .from(scorerVerdict)
    .where(gte(scorerVerdict.createdAt, new Date(now.getTime() - RATE_WINDOW_MS)))
  const proposals = await db
    .select()
    .from(improvementProposal)
    .orderBy(desc(improvementProposal.id))
    .limit(limit)
  const issueOf = new Map(proposals.map((p) => [p.id, p.issueNumber]))
  const failed = await db
    .select({
      id: scorerVerdict.id,
      scorer: scorerVerdict.scorer,
      role: scorerVerdict.role,
      label: scorerVerdict.label,
      reason: scorerVerdict.reason,
      cause: scorerVerdict.cause,
      taskId: scorerVerdict.taskId,
      proposalId: scorerVerdict.proposalId,
      createdAt: scorerVerdict.createdAt,
      repository: task.repository,
      issueNumber: task.issueNumber,
    })
    .from(scorerVerdict)
    .innerJoin(task, eq(task.id, scorerVerdict.taskId))
    .where(eq(scorerVerdict.failed, true))
    .orderBy(desc(scorerVerdict.id))
    .limit(limit)
  return {
    ...set,
    due: FAILURES_DUE,
    rates: ratesOf(recent),
    failures: failed.map(({ proposalId, createdAt, label, ...row }): ScorerVerdictView => ({
      ...row,
      title: titleOf(row.scorer),
      label: label ?? '',
      createdAt: createdAt.toISOString(),
      proposalIssue: proposalId === null ? null : (issueOf.get(proposalId) ?? null),
    })),
    proposals: proposals.map((p): ImprovementProposalView => ({
      id: p.id,
      scorer: p.scorer,
      title: titleOf(p.scorer),
      role: p.role,
      mode: p.mode,
      outcome: p.outcome,
      reason: p.reason,
      issueNumber: p.issueNumber,
      verdicts: p.verdictIds.length,
      passRate: p.passRate,
      createdAt: p.createdAt.toISOString(),
    })),
  }
}
