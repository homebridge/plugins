import process from 'node:process'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { checkRequester } from './request-form.js'

describe('who can make a request', () => {
  beforeEach(() => {
    vi.stubEnv('ISSUE_AUTHOR', 'someone')
    vi.stubEnv('AUTHOR_IS_MAINTAINER', 'false')
    vi.stubEnv('TEAM_CHECK', undefined)
    vi.stubEnv('CONFIRMED_PLUGIN', '')
    vi.stubGlobal('fetch', async address => address.startsWith('https://registry.npmjs.org/')
      ? Response.json({
          maintainers: [
            { name: 'the-developer' },
          ],
        })
      : new Response('', { status: 404 }))
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('accepts the npm maintainer, and nobody else', async () => {
    await expect(checkRequester('homebridge-example')).rejects.toThrow('Could not confirm that @someone develops')
    process.env.ISSUE_AUTHOR = 'the-developer'
    await expect(checkRequester('homebridge-example')).resolves.toBe('an npm maintainer of the plugin')
  })

  it('accepts someone that the team confirmed, only for that plugin', async () => {
    process.env.CONFIRMED_PLUGIN = 'homebridge-example'
    await expect(checkRequester('homebridge-example')).resolves.toContain('the Homebridge team confirmed')
    await expect(checkRequester('homebridge-other')).rejects.toThrow('Could not confirm')
    process.env.TEAM_CHECK = 'true'
    await expect(checkRequester('homebridge-other')).resolves.toContain('the Homebridge team confirmed')
  })
})
