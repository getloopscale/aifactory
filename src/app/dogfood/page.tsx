import { Check, CircleDashed, FlaskConical, Loader, Search, TriangleAlert, X } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useState } from 'react'

import type {
  DogfoodBoard,
  DogfoodFindingView,
  DogfoodJourneyView,
  DogfoodRoundView,
} from '../../shared/panel'
import {
  PageHeader,
  Pane,
  Quiet,
  Row,
  RowIcon,
  Rows,
  Surface,
  Workbench,
  type Tone,
} from '../components/ui/Surface'
import { useCopy } from '../lib/copy'
import { ago } from '../lib/format'
import { useResource } from '../lib/live'

type Mark = { icon: LucideIcon; tone: Tone }

const ROUND: Record<DogfoodRoundView['state'], Mark> = {
  running: { icon: Loader, tone: 'info' },
  passed: { icon: Check, tone: 'success' },
  found: { icon: TriangleAlert, tone: 'warning' },
  incomplete: { icon: CircleDashed, tone: 'neutral' },
}

const JOURNEY: Record<DogfoodJourneyView['state'], Mark> = {
  planned: { icon: CircleDashed, tone: 'neutral' },
  running: { icon: Loader, tone: 'info' },
  passed: { icon: Check, tone: 'success' },
  failed: { icon: X, tone: 'destructive' },
  unknown: { icon: CircleDashed, tone: 'warning' },
}

const FINDING: Record<DogfoodFindingView['state'], Mark> = {
  found: { icon: Search, tone: 'neutral' },
  not_reproduced: { icon: X, tone: 'neutral' },
  reproduced: { icon: TriangleAlert, tone: 'warning' },
  filed: { icon: TriangleAlert, tone: 'primary' },
  duplicate: { icon: TriangleAlert, tone: 'neutral' },
  held: { icon: TriangleAlert, tone: 'warning' },
  verified: { icon: Check, tone: 'success' },
  reopened: { icon: TriangleAlert, tone: 'destructive' },
}

/** The dogfooding board: each round of use of a release on staging, its journeys and what it found. */
export default function DogfoodPage() {
  const { t } = useCopy()
  const c = t.dogfood
  const board = useResource<DogfoodBoard>('/api/panel/dogfood', { stream: false })
  const [picked, setPicked] = useState<number>()
  const rounds = board.data?.rounds
  const round = rounds?.find((r) => r.id === picked) ?? rounds?.[0]
  const why = board.data
    ? board.data.mode === 'off'
      ? c.off
      : board.data.staging
        ? undefined
        : c.noStaging
    : undefined

  return (
    <Workbench
      columns="grid-cols-[280px_minmax(0,1fr)_minmax(0,1fr)]"
      header={
        <>
          <PageHeader title={c.heading} lede={c.intro} />
          {board.error ? <p className="mb-3 text-sm text-destructive">{board.error}</p> : null}
          {why ? <p className="mb-3 text-sm text-muted-foreground">{why}</p> : null}
        </>
      }
    >
      <Pane label={c.rounds}>
        <Surface title={c.rounds} icon={FlaskConical} count={rounds?.length}>
          {rounds ? (
            rounds.length === 0 ? (
              <Quiet>{c.empty}</Quiet>
            ) : (
              <Rows label={c.rounds}>
                {rounds.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      aria-pressed={r.id === round?.id}
                      onClick={() => setPicked(r.id)}
                      className={`flex w-full items-center gap-3 px-4 py-2.5 text-left ${r.id === round?.id ? 'bg-muted' : 'hover:bg-muted/50'}`}
                    >
                      <RowIcon {...ROUND[r.state]} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{r.tag}</span>
                        <span className="block truncate font-mono text-[11px] text-muted-foreground">
                          {c.roundStates[r.state]} · {c.modes[r.mode]} · {ago(r.startedAt)}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </Rows>
            )
          ) : (
            <Quiet>{t.layout.loading}</Quiet>
          )}
        </Surface>
      </Pane>
      <Pane label={c.journeys}>
        {round ? (
          <Surface
            title={c.journeys}
            count={round.journeys.length}
            lede={round.skippedTags.length ? c.skipped(round.skippedTags.join(', ')) : undefined}
          >
            <Rows label={c.journeys}>
              {round.journeys.map((j) => (
                <Row
                  key={j.journey}
                  lead={<RowIcon {...JOURNEY[j.state]} />}
                  title={j.journey}
                  meta={c.journeyStates[j.state]}
                  detail={`${c.mustSee}: ${j.oracle}${j.observed ? `\n${c.seen}: ${j.observed}` : ''}`}
                />
              ))}
            </Rows>
          </Surface>
        ) : null}
      </Pane>
      <Pane label={c.findings}>
        {round ? (
          <Surface title={c.findings} count={round.findings.length}>
            {round.findings.length === 0 ? (
              <Quiet>{c.noFindings}</Quiet>
            ) : (
              <Rows label={c.findings}>
                {round.findings.map((f) => (
                  <Row
                    key={f.id}
                    href={
                      f.issueNumber && board.data
                        ? `https://github.com/${board.data.repository}/issues/${f.issueNumber}`
                        : undefined
                    }
                    lead={<RowIcon {...FINDING[f.state]} />}
                    title={f.title}
                    meta={`${c.findingStates[f.state]} · ${c.severities[f.severity]} · ${f.source}${f.issueNumber ? ` · #${f.issueNumber}` : ''}`}
                    detail={`${c.expected}: ${f.expected}\n${c.seen}: ${f.actual}`}
                  />
                ))}
              </Rows>
            )}
          </Surface>
        ) : null}
      </Pane>
    </Workbench>
  )
}
