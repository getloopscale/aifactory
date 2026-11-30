import { describe, expect, it } from 'vitest'

import { stagingFromEnv } from './deps'

const SET = {
  FACTORY_DOGFOOD_STAGING_URL: ' https://staging.example ',
  FACTORY_DOGFOOD_STAGING_TOKEN: 'tok',
}

describe('the staging a round runs on', () => {
  it('is read from the address and the token, with the test repositories it names', () => {
    const env = { ...SET, FACTORY_DOGFOOD_REPOSITORIES: 'o/one, o/two.js ,' }
    expect(stagingFromEnv(env)).toEqual({
      url: 'https://staging.example',
      token: 'tok',
      repositories: ['o/one', 'o/two.js'],
    })
  })

  it.each([
    ['the address', { ...SET, FACTORY_DOGFOOD_STAGING_URL: '' }],
    ['the token', { ...SET, FACTORY_DOGFOOD_STAGING_TOKEN: ' ' }],
  ])('is none without %s', (_name, env) => {
    expect(stagingFromEnv(env)).toBeUndefined()
  })

  it('drops a repository name that is not owner/name', () => {
    const env = { ...SET, FACTORY_DOGFOOD_REPOSITORIES: 'o/one, https://x/y/z, lonely, o/two;rm' }
    expect(stagingFromEnv(env)?.repositories).toEqual(['o/one'])
  })
})
