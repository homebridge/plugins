import type { CheckId, Finding } from './workspace/findings.js'

import { Buffer } from 'node:buffer'

/**
 * The GitHub repository checks.
 *
 * These run in the action itself, not in the container that installs and runs
 * the plugin. They need a token so the GitHub API does not rate limit them, and
 * the only token to hand is the workflow's, which can write to issues. Inside
 * the container the plugin's own code can read the environment, so it could
 * have posted as the bot. The container now only says which repository to look
 * at, and the token never leaves the action.
 */

export interface GitHubRepoTarget {
  author: string
  repo: string
  directory: string
  npmVersion: string
}

export interface GitHubRepoResults {
  passed: string[]
  failed: string[]
  // The same results for the three levels, see `levels.ts`
  findings: Finding[]
}

export type Fetch = (url: string, init: { headers: Record<string, string> }) => Promise<{
  status: number
  json: () => Promise<any>
  text: () => Promise<string>
}>

const GITHUB_API = 'https://api.github.com'
const USER_AGENT = 'Homebridge Plugin Checks'
const GITHUB_ACCEPT = 'application/vnd.github+json'
const NAME_PART = /^[\w.-]+$/

function isSafePart(part: unknown): part is string {
  return typeof part === 'string' && NAME_PART.test(part) && part !== '.' && part !== '..'
}

/**
 * The container is where the plugin runs, so what it reports is checked here
 * before it becomes part of an API URL. Anything odd gives null and the checks
 * fail instead of being pointed somewhere else.
 */
export function parseGitHubRepoTarget(value: unknown): GitHubRepoTarget | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const { author, repo, directory, npmVersion } = value as Record<string, unknown>
  if (!isSafePart(author) || !isSafePart(repo)) {
    return null
  }
  if (typeof directory !== 'string' || typeof npmVersion !== 'string') {
    return null
  }
  if (directory && !directory.replace(/\/$/, '').split('/').every(isSafePart)) {
    return null
  }
  return { author, repo, directory, npmVersion }
}

export function describeGitHubApiError(statusCode: number): string {
  return statusCode === 403 || statusCode === 429
    ? `GitHub API returned HTTP ${statusCode} (rate limited or forbidden) - this is not a problem with the plugin, please run the checks again later`
    : `GitHub API returned HTTP ${statusCode}`
}

export function handleError(e: unknown): string {
  return e instanceof Error
    ? e.message
    : String(e)
}

export function repoApiUrl(author: string, repo: string): string {
  return `${GITHUB_API}/repos/${encodeURIComponent(author)}/${encodeURIComponent(repo)}`
}

export function githubHeaders(token: string): Record<string, string> {
  return {
    'User-Agent': USER_AGENT,
    'Accept': GITHUB_ACCEPT,
    ...(token && { Authorization: `Bearer ${token}` }),
  }
}

export async function checkGitHubRepo(
  target: GitHubRepoTarget,
  token: string,
  fetcher: Fetch = globalThis.fetch as unknown as Fetch,
): Promise<GitHubRepoResults> {
  const passed: string[] = []
  const failed: string[] = []
  const findings: Finding[] = []
  const pass = (check: CheckId, message: string) => {
    passed.push(message)
    findings.push({ check, outcome: 'pass', message })
  }
  const fail = (check: CheckId, message: string, outcome: 'problem' | 'error' = 'problem') => {
    failed.push(message)
    findings.push({ check, outcome, message })
  }

  const headers = githubHeaders(token)
  const repoUrl = repoApiUrl(target.author, target.repo)

  // The version in the repo's package.json should match the one on npm
  if (!target.npmVersion) {
    pass('github-version', 'GitHub Repo: version sync check skipped (package not yet published to NPM)')
  } else {
    try {
      const path = `${target.directory}package.json`.split('/').map(encodeURIComponent).join('/')
      const res = await fetcher(`${repoUrl}/contents/${path}`, { headers })
      if (res.status === 404) {
        await res.text()
        fail('github-version', 'GitHub Repo: package.json file not found')
      } else if (res.status !== 200) {
        await res.text()
        fail('github-version', `GitHub Repo: could not retrieve package.json content as ${describeGitHubApiError(res.status)}`, 'error')
      } else {
        const data = await res.json()
        if (!data.content) {
          fail('github-version', 'GitHub Repo: could not retrieve package.json content from GitHub API', 'error')
        } else {
          const gitHubVersion = JSON.parse(Buffer.from(data.content, 'base64').toString()).version
          if (!gitHubVersion) {
            fail('github-version', 'GitHub Repo: package.json does not contain a version property')
          } else if (gitHubVersion === target.npmVersion) {
            pass('github-version', `GitHub Repo: version in package.json (v${gitHubVersion}) matches NPM version (v${target.npmVersion})`)
          } else {
            fail('github-version', `GitHub Repo: version mismatch - NPM has v${target.npmVersion} but GitHub package.json has v${gitHubVersion}`)
          }
        }
      }
    } catch (e) {
      fail('github-version', `GitHub Repo: could not check package.json version as ${handleError(e)}`, 'error')
    }
  }

  // The repository itself: public, not archived, issues on, and with releases
  try {
    const res = await fetcher(repoUrl, { headers })
    if (res.status !== 200) {
      await res.text()
      fail('source-public', `GitHub Repo: could not request information as ${describeGitHubApiError(res.status)}`, res.status === 404
        ? 'problem'
        : 'error')
      return { passed, failed, findings }
    }
    const repoData = await res.json()

    if (repoData.private) {
      fail('source-public', 'GitHub Repo: should not be private')
    } else {
      pass('source-public', 'GitHub Repo: repository is public')
    }
    if (repoData.archived) {
      fail('not-archived', 'GitHub Repo: should not be archived')
    } else {
      pass('not-archived', 'GitHub Repo: repository is not archived')
    }
    if (repoData.has_issues) {
      pass('issues-enabled', 'GitHub Repo: issues are enabled')
    } else {
      fail('issues-enabled', 'GitHub Repo: should have issues enabled')
    }
  } catch (e) {
    fail('source-public', `GitHub Repo: could not request information as ${handleError(e)}`, 'error')
    return { passed, failed, findings }
  }

  try {
    const res = await fetcher(`${repoUrl}/releases`, { headers })
    if (res.status !== 200) {
      await res.text()
      fail('github-releases', `GitHub Repo: could not check releases as ${describeGitHubApiError(res.status)}`, 'error')
    } else {
      const releases = await res.json()
      if (Array.isArray(releases) && releases.length > 0) {
        pass('github-releases', 'GitHub Repo: contains releases')
      } else {
        fail('github-releases', 'GitHub Repo: should contain releases')
      }
    }
  } catch (e) {
    fail('github-releases', `GitHub Repo: could not check releases as ${handleError(e)}`, 'error')
  }

  return { passed, failed, findings }
}
