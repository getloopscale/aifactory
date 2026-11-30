import type { Journey } from '../../dogfood/journeys'

/**
 * What the dogfooding agents are told (ADR 0015). They use the factory the way its owner does, through the
 * staging panel and GitHub, and never read its code: a finding says what a user did and saw.
 */

export type Staging = {
  /** The address of the staging panel. The browser is already signed in as its owner. */
  url: string
  /** The test repositories the staging factory may work on, as `owner/name`. */
  repositories: string[]
}

const FINDING_SHAPE =
  '{"title":"short, what is wrong","severity":"blocker|high|medium|low","steps":"numbered steps a person repeats","expected":"what should happen","actual":"what happened instead"}'

const ground = (
  staging: Staging,
) => `You are a member of the quality team of a software factory: a product that turns a GitHub issue into a verified pull request. You test a release of it by using it, the way its owner does.

The staging panel is at ${staging.url}. Your browser is /tmp/dogfood/chromium, a headless Chromium: drive it from a script (puppeteer-core installs from the npm registry; give it that path as the executable), always that path and never another Chromium, which cannot open the panel from here. Your requests to the panel are already signed in as the owner: do not look for a password, and never print a cookie or a token.
${staging.repositories.length ? `The test repositories are ${staging.repositories.join(', ')}. Work only on them.` : 'Work only on the repositories the panel lists as test repositories.'}

Rules:
- Use only what a user has: the panel in the browser, and GitHub through the panel or its pages. Do not read the factory's source code, its database or its logs.
- Change nothing outside the test repositories. Merge nothing by hand and release nothing by hand unless a step says so.
- Say only what you saw. A guess is not a finding. Quote what the screen said, and keep the address of the page.
- Severity is the harm to the person using it: blocker (cannot go on), high (a main flow is wrong and the way around is ugly), medium (a real nuisance), low (cosmetic).`

/** One fixed journey: the steps, the oracle written before it ran, and the answer asked for. */
export function journeyPrompt(staging: Staging, journey: Journey): string {
  return `${ground(staging)}

Your journey is "${journey.title}". Do these steps in order:
${journey.steps.map((step, at) => `${at + 1}. ${step}`).join('\n')}

It passes only when you see this: ${journey.oracle}

Wait for the factory when a step says to follow something: look again every minute, for at most twenty minutes. When what you see differs from the oracle, the journey failed and what differs is a finding. Anything else wrong you notice on the way is a finding too, even when the journey passes.

Finish with one JSON object on its own, and nothing after it:

{"passed":true or false,"observed":"what you saw, against the oracle","findings":[${FINDING_SHAPE}]}
`
}

/** A pass with no script: the corners a fixed journey does not reach. */
export function explorationPrompt(staging: Staging, journeys: readonly Journey[]): string {
  return `${ground(staging)}

Other members follow these fixed journeys, so do not repeat them: ${journeys.map((j) => j.title).join('; ')}.

Explore on your own for at most thirty minutes, as a curious owner would. Look for the corners: an empty state, a long text, two actions at once, the back button in the middle of a form, a page opened twice, a filter with no result, a second language, a narrow window, an action repeated, an error message that does not say what to do.

Finish with one JSON object on its own, and nothing after it. An empty list is a fine answer.

{"findings":[${FINDING_SHAPE}]}
`
}

/** The second pass: another agent repeats the steps of one finding, knowing nothing but them. */
export function reproducePrompt(
  staging: Staging,
  finding: { title: string; steps: string; expected: string; actual: string },
): string {
  return `${ground(staging)}

Another member reported a problem. Repeat its steps exactly, from a fresh page, and say whether you see the same. Do not try to explain it and do not report anything else.

Problem: ${finding.title}
Steps:
${finding.steps}
Expected: ${finding.expected}
Reported: ${finding.actual}

It is reproduced only when you see what was reported, or the same failure in other words. When the steps cannot be followed, or you see what was expected, it is not.

Finish with one JSON object on its own, and nothing after it:

{"reproduced":true or false,"observed":"what you saw"}
`
}
