import { Link } from 'react-router'

import type { SelfImprovementBoard } from '../../shared/panel'
import {
  PageHeader,
  Pane,
  Quiet,
  Row,
  Rows,
  Surface,
  TABLE,
  TONE_DOT,
  Workbench,
  type Tone,
} from '../components/ui/Surface'
import { useCopy } from '../lib/copy'
import { ago } from '../lib/format'
import { useResource } from '../lib/live'

const OUTCOME_TONE: Record<SelfImprovementBoard['proposals'][number]['outcome'], Tone> = {
  proposed: 'success',
  skipped: 'neutral',
  error: 'destructive',
}

const Dot = ({ tone }: { tone: Tone }) => (
  <span aria-hidden className={`size-2 shrink-0 rounded-full ${TONE_DOT[tone]}`} />
)

const issueUrl = (repository: string, number: number) =>
  `https://github.com/${repository}/issues/${number}`

/** The share that passed as a whole percentage, or nothing when none was judged. */
export const percent = (passed: number, judged: number): string | undefined =>
  judged === 0 ? undefined : `${Math.round((passed / judged) * 100)}%`

/** The self-improvement page: what the scorers judged, the verdicts that failed and what was proposed. */
export default function SelfImprovementPage() {
  const { t } = useCopy()
  const c = t.selfImprovement
  const board = useResource<SelfImprovementBoard>('/api/panel/self-improvement', {
    stream: false,
    everyMs: 60_000,
  })
  const data = board.data
  const now = Date.now()
  /** A scorer's name in the owner's language, or the one the server gave for a scorer this build does not know. */
  const named = (scorer: string, title: string) => c.scorers[scorer] ?? title
  return (
    <Workbench
      columns="grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
      header={
        <>
          <PageHeader
            title={c.heading}
            lede={
              data
                ? c.summary({
                    mode: c.modes[data.mode],
                    sample: data.sample,
                    model: data.judgeModel,
                  })
                : c.intro
            }
          />
          {board.error ? <p className="mb-3 text-sm text-destructive">{board.error}</p> : null}
        </>
      }
    >
      <Pane label={c.rates}>
        <Surface title={c.rates}>
          {data ? (
            <div className="overflow-x-auto">
              <table className={TABLE.table}>
                <thead className={TABLE.head}>
                  <tr>
                    <th className={TABLE.th}>{c.scorer}</th>
                    <th className={TABLE.th}>{c.agent}</th>
                    <th className={`${TABLE.th} text-right`}>{c.judged}</th>
                    <th className={`${TABLE.th} text-right`}>{c.passed}</th>
                    <th className={`${TABLE.th} text-right`}>{c.waiting}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rates.map((rate) => (
                    <tr key={`${rate.scorer}:${rate.role}`} className={TABLE.row}>
                      <td className={TABLE.td}>{named(rate.scorer, rate.title)}</td>
                      <td className={`${TABLE.td} font-mono text-xs`}>{rate.role}</td>
                      <td
                        className={TABLE.number}
                        title={rate.unclear ? c.unclear(rate.unclear) : undefined}
                      >
                        {rate.judged}
                      </td>
                      <td className={TABLE.number}>
                        {percent(rate.passed, rate.judged) ?? (
                          <span className="font-sans text-muted-foreground">{c.noneJudged}</span>
                        )}
                      </td>
                      <td className={TABLE.number}>{c.waitingOf(rate.waiting, data.due)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Quiet>{t.layout.loading}</Quiet>
          )}
        </Surface>
        <Surface title={c.proposals} count={data?.proposals.length}>
          {data?.proposals.length ? (
            <Rows label={c.proposals}>
              {data.proposals.map((p) => (
                <Row
                  key={p.id}
                  href={p.issueNumber ? issueUrl(data.repository, p.issueNumber) : undefined}
                  lead={<Dot tone={OUTCOME_TONE[p.outcome]} />}
                  title={
                    p.issueNumber
                      ? `${c.issue(p.issueNumber)} · ${c.outcomes[p.outcome]}`
                      : p.mode === 'trial' && p.outcome === 'proposed'
                        ? c.trialOnly
                        : c.outcomes[p.outcome]
                  }
                  meta={c.proposalLine({
                    scorer: named(p.scorer, p.title),
                    role: p.role,
                    verdicts: p.verdicts,
                    when: ago(p.createdAt, now, t.time),
                  })}
                  detail={p.reason}
                />
              ))}
            </Rows>
          ) : (
            <Quiet>{data ? c.noProposals : t.layout.loading}</Quiet>
          )}
        </Surface>
      </Pane>
      <Pane label={c.failures}>
        <Surface title={c.failures} count={data?.failures.length}>
          {data?.failures.length ? (
            <Rows label={c.failures}>
              {data.failures.map((v) => (
                <Row
                  key={v.id}
                  lead={<Dot tone={v.proposalIssue ? 'info' : 'warning'} />}
                  title={`${named(v.scorer, v.title)} · ${v.label}`}
                  meta={c.verdictLine({ role: v.role, when: ago(v.createdAt, now, t.time) })}
                  detail={v.cause ? `${v.reason}\n${c.cause}: ${v.cause}` : v.reason}
                  below={
                    <span className="flex flex-wrap gap-x-3 px-4 pb-2.5 pl-9 text-xs">
                      <Link to={`/tasks/${v.taskId}`} className="text-primary hover:underline">
                        {c.task(v.repository, v.issueNumber)}
                      </Link>
                      {v.proposalIssue ? (
                        <a
                          href={issueUrl(data.repository, v.proposalIssue)}
                          target="_blank"
                          rel="noreferrer"
                          className="text-primary hover:underline"
                        >
                          {c.covered(v.proposalIssue)}
                        </a>
                      ) : null}
                    </span>
                  }
                />
              ))}
            </Rows>
          ) : (
            <Quiet>{data ? c.noFailures : t.layout.loading}</Quiet>
          )}
        </Surface>
      </Pane>
    </Workbench>
  )
}
