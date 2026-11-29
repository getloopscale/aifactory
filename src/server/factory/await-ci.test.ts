import { describe, expect, it } from 'vitest'

import { pendingCompletionOf } from './await-ci'

describe('the pending completion of an integration (#803)', () => {
  it('reads what a claimed integration still has to do', () => {
    expect(
      pendingCompletionOf({
        integratedBy: 'person',
        mergedSha: 'm',
        pendingCompletion: { attempts: 3, agentSummary: 'did it', advanced: { developSha: 'd' } },
      }),
    ).toEqual({
      integratedBy: 'person',
      attempts: 3,
      agentSummary: 'did it',
      advanced: { developSha: 'd' },
    })
  })

  it("takes an unnamed merge for GitHub's auto-merge, and fills what the run did not record", () => {
    expect(pendingCompletionOf({ pendingCompletion: {} })).toEqual({
      integratedBy: 'auto-merge',
      attempts: 1,
      agentSummary: '',
    })
  })

  it('finds nothing pending on a completed event, or on none', () => {
    expect(pendingCompletionOf({ mergedSha: 'm', preRelease: 'pre/7-m' })).toBeNull()
    expect(pendingCompletionOf({ pendingCompletion: null })).toBeNull()
    expect(pendingCompletionOf(null)).toBeNull()
  })
})
