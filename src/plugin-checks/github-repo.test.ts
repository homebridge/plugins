import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { checkGitHubRepo, parseGitHubRepoTarget } from './github-repo.js'

const here = import.meta.dirname

/**
 * The container installs and runs the plugin being checked, so anything in its
 * environment is readable by that plugin. The workflow token can write to
 * issues, so a plugin could have posted as the bot or changed its own result.
 */
describe('the plugin container', () => {
  it('is never given the workflow token', () => {
    const action = readFileSync(join(here, 'index.ts'), 'utf8')
    const container = readFileSync(join(here, 'workspace', 'index.ts'), 'utf8')

    expect(action).not.toMatch(/GITHUB_TOKEN/)
    expect(container).not.toMatch(/GITHUB_TOKEN/)
  })
})

function reply(status: number, body: unknown = {}) {
  return {
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

function fakeGitHub(routes: Record<string, ReturnType<typeof reply>>) {
  const calls: Array<{ url: string, headers: Record<string, string> }> = []
  const fetcher = async (url: string, init: { headers: Record<string, string> }) => {
    calls.push({ url, headers: init.headers })
    return routes[url] ?? reply(404)
  }
  return { calls, fetcher }
}

const target = {
  author: 'owner',
  repo: 'homebridge-example',
  directory: '',
  npmVersion: '1.2.3',
  name: 'homebridge-example',
}
const base = 'https://api.github.com/repos/owner/homebridge-example'
function packageJson(version: string, name = 'homebridge-example') {
  return reply(200, {
    content: Buffer.from(JSON.stringify({ version, name })).toString('base64'),
  })
}

describe('checking the github repository from the action', () => {
  it('passes a healthy repository and sends the token only to the github api', async () => {
    const { calls, fetcher } = fakeGitHub({
      [`${base}/contents/package.json`]: packageJson('1.2.3'),
      [base]: reply(200, { private: false, archived: false, has_issues: true }),
      [`${base}/releases`]: reply(200, [
        { tag_name: 'v1.2.3' },
      ]),
      [`${base}/private-vulnerability-reporting`]: reply(200, { enabled: true }),
    })

    const result = await checkGitHubRepo(target, 'secret', fetcher)

    expect(result.failed).toEqual([])
    expect(result.passed).toEqual([
      'GitHub Repo: version in package.json (v1.2.3) matches NPM version (v1.2.3)',
      'GitHub Repo: repository is public',
      'GitHub Repo: repository is not archived',
      'GitHub Repo: issues are enabled',
      'GitHub Repo: private vulnerability reporting is enabled',
      'GitHub Repo: contains releases',
    ])
    expect(calls.every(call => call.url.startsWith('https://api.github.com/'))).toBe(true)
    expect(calls.every(call => call.headers.Authorization === 'Bearer secret')).toBe(true)
  })

  it('reports a version mismatch, a private repo, no issues and no releases', async () => {
    const { fetcher } = fakeGitHub({
      [`${base}/contents/package.json`]: packageJson('1.2.2'),
      [base]: reply(200, { private: true, archived: true, has_issues: false }),
      [`${base}/releases`]: reply(200, []),
    })

    const result = await checkGitHubRepo(target, 'secret', fetcher)

    expect(result.failed).toEqual([
      'GitHub Repo: version mismatch - NPM has v1.2.3 but GitHub package.json has v1.2.2',
      'GitHub Repo: should not be private',
      'GitHub Repo: should not be archived',
      'GitHub Repo: should have issues enabled',
      'GitHub Repo: should contain releases',
    ])
  })

  it.each([
    [
      '1.3.0',
      'pass',
    ],
    [
      '1.2.4-beta.0',
      'pass',
    ],
    [
      '0.0.0-development',
      'pass',
    ],
    [
      '1.2.3-beta.4',
      'problem',
    ],
    [
      '1.2.2',
      'problem',
    ],
    [
      'next',
      'problem',
    ],
  ])('compares version %s on GitHub with 1.2.3 on npm: %s', async (version, outcome) => {
    const { fetcher } = fakeGitHub({
      [`${base}/contents/package.json`]: packageJson(version),
    })
    const { findings } = await checkGitHubRepo(target, 'secret', fetcher)
    expect(findings.find(x => x.check === 'github-version')?.outcome).toBe(outcome)
  })

  it.each([
    [
      packageJson('1.2.3'),
      'pass',
    ],
    [
      packageJson('1.2.3', 'homebridge-another'),
      'problem',
    ],
    [
      packageJson('1.2.3', '@me/homebridge-example'),
      'problem',
    ],
    [
      reply(500),
      'skipped',
    ],
    // Nobody can see if the code is there, so it is not only an old version
    [
      reply(404),
      'problem',
    ],
  ])('looks if the repository is the one of this plugin (%#)', async (file, outcome) => {
    const { fetcher } = fakeGitHub({ [`${base}/contents/package.json`]: file })
    const { findings, failed } = await checkGitHubRepo(target, 'secret', fetcher)
    expect(findings.find(x => x.check === 'github-name')?.outcome).toBe(outcome)
    expect(failed.join()).not.toContain('another `name`')
  })

  it('reads package.json from a monorepo directory', async () => {
    const { calls, fetcher } = fakeGitHub({
      [`${base}/contents/packages/plugin/package.json`]: packageJson('1.2.3'),
    })

    const result = await checkGitHubRepo({ ...target, directory: 'packages/plugin/' }, 'secret', fetcher)

    expect(calls[0].url).toBe(`${base}/contents/packages/plugin/package.json`)
    expect(result.passed[0]).toMatch(/matches NPM version/)
  })

  it('says a rate limit is not the plugin\'s fault', async () => {
    const { fetcher } = fakeGitHub({
      [`${base}/contents/package.json`]: reply(403),
      [base]: reply(429),
    })

    const result = await checkGitHubRepo(target, 'secret', fetcher)

    expect(result.failed).toEqual([
      'GitHub Repo: could not retrieve package.json content as GitHub API returned HTTP 403 (rate limited or forbidden) - this is not a problem with the plugin, please run the checks again later',
      'GitHub Repo: could not request information as GitHub API returned HTTP 429 (rate limited or forbidden) - this is not a problem with the plugin, please run the checks again later',
    ])
  })

  it('skips the version check for a package not yet on npm', async () => {
    const { calls, fetcher } = fakeGitHub({})

    const result = await checkGitHubRepo({ ...target, npmVersion: '' }, 'secret', fetcher)

    expect(result.passed[0]).toBe('GitHub Repo: version sync check skipped (package not yet published to NPM)')
    expect(calls.some(call => call.url.includes('/contents/'))).toBe(false)
  })
})

describe('reporting a security problem in private', () => {
  const open = { private: false, archived: false, has_issues: true }

  it.each([
    [
      'is on',
      open,
      reply(200, { enabled: true }),
      'pass',
    ],
    [
      'is off',
      open,
      reply(200, { enabled: false }),
      'problem',
    ],
    // These are not a problem with the plugin
    [
      'has an answer that we do not know',
      open,
      reply(200, {}),
      'error',
    ],
    [
      'has no answer, as there were too many questions',
      open,
      reply(403),
      'error',
    ],
    [
      'has no answer, as GitHub has a problem',
      open,
      reply(500),
      'error',
    ],
    // GitHub answers with 422 for these. `not-archived` and `source-public` report it
    [
      'is for an archived repository',
      { ...open, archived: true },
      reply(422),
      'skipped',
    ],
    [
      'is for a private repository',
      { ...open, private: true },
      reply(422),
      'skipped',
    ],
  ])('%s', async (_, repo, answer, outcome) => {
    const { calls, fetcher } = fakeGitHub({
      [base]: reply(200, repo),
      [`${base}/private-vulnerability-reporting`]: answer,
    })
    const { findings } = await checkGitHubRepo(target, 'secret', fetcher)

    expect(findings.filter(x => x.check === 'security-reporting').map(x => x.outcome)).toEqual([outcome])
    expect(calls.some(x => x.url.endsWith('/private-vulnerability-reporting'))).toBe(outcome !== 'skipped')
  })

  it('says where the developer can enable it', async () => {
    const { fetcher } = fakeGitHub({
      [base]: reply(200, open),
      [`${base}/private-vulnerability-reporting`]: reply(200, { enabled: false }),
    })
    const { failed } = await checkGitHubRepo(target, 'secret', fetcher)

    expect(failed.join()).toContain('https://github.com/owner/homebridge-example/settings/security_analysis')
  })
})

describe('reading the repository details the container reports', () => {
  it('accepts an owner, repo and directory', () => {
    expect(parseGitHubRepoTarget({ ...target, directory: 'packages/plugin/', name: 'something-else' }, 'homebridge-example')).toEqual({ ...target, directory: 'packages/plugin/' })
  })

  it.each([
    [
      'an owner that climbs out of the path',
      { ...target, author: '..' },
    ],
    [
      'a repo with a slash in it',
      { ...target, repo: 'a/b' },
    ],
    [
      'a directory that climbs out',
      { ...target, directory: '../../orgs/homebridge/' },
    ],
    [
      'a query string',
      { ...target, repo: 'x?per_page=100' },
    ],
    [
      'a missing version',
      { author: 'owner', repo: 'r', directory: '' },
    ],
    ['something that is not an object', 'owner/repo'],
  ])('refuses %s', (_name, value) => {
    expect(parseGitHubRepoTarget(value, 'homebridge-example')).toBeNull()
  })
})
