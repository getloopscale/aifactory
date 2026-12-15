import { Alert, Badge, Button } from '@getloopscale/ui'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'

import { SAMPLE_RUN, sampleAt, sampleLength } from '../../shared/sample-run'
import { StageBadge } from '../components/Badges'
import { PlanSection } from '../components/PlanSection'
import { Deliveries, Evidence, Reviews } from '../components/TaskDetail'
import { PageHeader, STACK, Surface } from '../components/ui/Surface'
import { useCopy } from '../lib/copy'
import { describeEvent, itemName } from '../lib/format'
import type { SampleStep } from '../../shared/sample-run'

/** How long the replay stays on a stage before it moves to the next. */
export const STEP_MS = 2500

/** The task id the sample's views are given: no task of an install has it, and nothing is asked of it. */
const NO_TASK = 0

/**
 * A recorded run of a real task, replayed stage by stage for an install that cannot run one yet (#1107). It reads
 * only the recording bundled with the panel: no request, no agent, no sandbox, no GitHub call, and nothing saved.
 * Every block says it is a sample, so nobody reads it as work of this install.
 */
export default function SamplePage() {
  const { t } = useCopy()
  const total = sampleLength()
  const [step, setStep] = useState(0)
  const [playing, setPlaying] = useState(true)
  const view = sampleAt(step)

  useEffect(() => {
    if (!playing || view.last) return
    const timer = setTimeout(() => setStep((s) => s + 1), STEP_MS)
    return () => clearTimeout(timer)
  }, [playing, step, view.last])

  const run = SAMPLE_RUN
  const restart = () => {
    setStep(0)
    setPlaying(true)
  }

  return (
    <div data-sample="true" className={STACK}>
      <PageHeader
        above={
          <Link to="/setup" className="text-sm text-muted-foreground hover:text-foreground">
            {t.sample.back}
          </Link>
        }
        title={t.sample.title(run.task.title)}
        actions={
          <>
            {view.last ? null : (
              <Button size="sm" variant="secondary" onClick={() => setPlaying((p) => !p)}>
                {playing ? t.sample.pause : t.sample.play}
              </Button>
            )}
            {view.last ? null : (
              <Button size="sm" variant="secondary" onClick={() => setStep((s) => s + 1)}>
                {t.sample.next}
              </Button>
            )}
            <Button size="sm" onClick={restart}>
              {t.sample.restart}
            </Button>
          </>
        }
      />
      <Alert
        intent="info"
        title={t.sample.notice}
        description={t.sample.noticeDescription(run.provenance.repository)}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
        <Badge variant="outline">{t.sample.badge}</Badge>
        <span className="font-mono text-xs">{itemName(run.task)}</span>
        <span className="font-mono text-xs">{run.task.repository}</span>
        <span data-testid="sample-stage">
          <StageBadge
            stage={view.stage}
            integrated={view.stage === 'done' || view.stage === 'released'}
          />
        </span>
        <span aria-live="polite">{t.sample.progress(view.step + 1, total)}</span>
        {view.pullRequestUrl ? (
          <a
            href={view.pullRequestUrl}
            className="text-foreground underline underline-offset-2"
            target="_blank"
            rel="noreferrer"
          >
            {t.task.pullRequest}
          </a>
        ) : null}
        {view.release ? (
          <a
            href={view.release.url}
            className="font-medium text-foreground underline underline-offset-2"
            target="_blank"
            rel="noreferrer"
          >
            {t.task.release(view.release.tag)}
          </a>
        ) : null}
      </div>
      <Stages steps={view.steps} />
      <PlanSection plans={view.plans} />
      <Evidence evidence={view.evidence} taskId={NO_TASK} />
      <Reviews reviews={view.reviews} runs={[]} timeline={[]} />
      <Deliveries deliveries={view.deliveries} />
      <Surface title={t.sample.source}>
        <p className="px-4 py-3 text-sm text-muted-foreground">{run.provenance.source}</p>
      </Surface>
    </div>
  )
}

/**
 * The stages the task had entered, oldest first, each with what the factory recorded, its time when the public
 * record dates it, and where the step is read from. A stage with no date says so rather than show an hour.
 */
function Stages({ steps }: { steps: SampleStep[] }) {
  const { t, language } = useCopy()
  const hour = new Intl.DateTimeFormat(language, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'UTC',
  })
  return (
    <Surface title={t.task.timeline}>
      <ol aria-label={t.task.timeline} className="divide-y divide-border">
        {steps.map((s) => {
          const what = describeEvent({ ...s, at: s.at ?? '' }, t.events)
          return (
            <li key={s.id} data-stage={s.stage} className="px-4 py-2.5">
              <p className="flex items-baseline gap-2 text-sm">
                <span className="font-medium text-foreground">{t.stages[s.stage]}</span>
                <span className="ml-auto shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                  {s.at ? t.sample.at(hour.format(new Date(s.at))) : t.sample.undated}
                </span>
              </p>
              {what ? <p className="mt-0.5 text-xs text-muted-foreground">{what}</p> : null}
              <p className="mt-0.5 text-xs text-muted-foreground">{t.sample.from(s.source)}</p>
            </li>
          )
        })}
      </ol>
    </Surface>
  )
}
