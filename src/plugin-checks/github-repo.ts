import type { CheckId, Finding } from './workspace/findings.js'

import { Buffer } from 'node:buffer'

import semver from 'semver'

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
  // The npm name of the plugin. The action knows it, so it does not come from the container
  name: string
}

export interface GitHubRepoResults {
  passed: string[]
  failed: string[]
  // The same results for the report, see `levels.ts`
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
// Tools such as semantic-release keep this in the repo, and set the real version when they publish
const PLACEHOLDER_VERSION = /^0\.0\.0(?:-|$)/
const NPM_NAME = /^[@\w./-]{1,214}$/
const NAME_PART = /^[\w.-]+$/

function isSafePart(part: unknown): part is string {
  return typeof part === 'string' && NAME_PART.test(part) && part !== '.' && part !== '..'
}

/**
 * The container is where the plugin runs, so what it reports is checked here
 * before it becomes part of an API URL. Anything odd gives null and the checks
 * fail instead of being pointed somewhere else.
 */
export function parseGitHubRepoTarget(value: unknown, name: string): GitHubRepoTarget | null {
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
  return {
    author,
    repo,
    directory,
    npmVersion,
    name,
  }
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

function isNewer(version: string, than: string): boolean {
  return !!semver.valid(version) && !!semver.valid(than) && semver.gt(version, than)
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
  let hasSettings = true

  // When the repo has an older version than npm, the published code is not there. A newer one is only being prepared
  let gitHubName: unknown
  let isMissing = false
  if (!target.npmVersion) {
    pass('github-version', 'GitHub Repo: version sync check skipped (package not yet published to NPM)')
  } else {
    try {
      const path = `${target.directory}package.json`.split('/').map(encodeURIComponent).join('/')
      const res = await fetcher(`${repoUrl}/contents/${path}`, { headers })
      if (res.status === 404) {
        await res.text()
        // Worse than an old version, as nobody can see if the code of the plugin is there. So `github-name` reports it
        isMissing = true
        findings.push({ check: 'github-version', outcome: 'skipped', message: 'GitHub Repo: there is no package.json file to read the version from' })
      } else if (res.status !== 200) {
        await res.text()
        fail('github-version', `GitHub Repo: could not retrieve package.json content as ${describeGitHubApiError(res.status)}`, 'error')
      } else {
        const data = await res.json()
        if (!data.content) {
          fail('github-version', 'GitHub Repo: could not retrieve package.json content from GitHub API', 'error')
        } else {
          const { name, version: gitHubVersion } = JSON.parse(Buffer.from(data.content, 'base64').toString())
          gitHubName = name
          if (!gitHubVersion) {
            fail('github-version', 'GitHub Repo: package.json does not contain a version property')
          } else if (gitHubVersion === target.npmVersion) {
            pass('github-version', `GitHub Repo: version in package.json (v${gitHubVersion}) matches NPM version (v${target.npmVersion})`)
          } else if (isNewer(gitHubVersion, target.npmVersion)) {
            pass('github-version', `GitHub Repo: version in package.json (v${gitHubVersion}) is newer than the one on NPM (v${target.npmVersion})`)
          } else if (PLACEHOLDER_VERSION.test(gitHubVersion)) {
            pass('github-version', `GitHub Repo: version in package.json (v${gitHubVersion}) is only filled in when the plugin is published`)
          } else {
            fail('github-version', `GitHub Repo: version mismatch - NPM has v${target.npmVersion} but GitHub package.json has v${gitHubVersion}`)
          }
        }
      }
    } catch (e) {
      fail('github-version', `GitHub Repo: could not check package.json version as ${handleError(e)}`, 'error')
    }
  }

  // Without this, a plugin could point to the repository of any other plugin
  if (isMissing) {
    fail('github-name', `GitHub Repo: \`${target.directory}package.json\` was not found. When the plugin is in a folder of the repository, set \`repository.directory\` in \`package.json\` to that folder`)
  } else if (gitHubName === undefined) {
    findings.push({ check: 'github-name', outcome: 'skipped', message: 'GitHub Repo: the name of the plugin could not be read from the package.json file' })
  } else if (gitHubName === target.name) {
    findings.push({ check: 'github-name', outcome: 'pass', message: 'GitHub Repo: name in package.json matches the plugin' })
  } else {
    findings.push({
      check: 'github-name',
      outcome: 'problem',
      message: `GitHub Repo: \`${target.directory}package.json\` has another \`name\` than \`${target.name}\`${typeof gitHubName === 'string' && NPM_NAME.test(gitHubName)
        ? ` (\`${gitHubName}\`)`
        : ''}. When the plugin is in a folder of the repository, set \`repository.directory\` in \`package.json\` to that folder`,
    })
  }

  // The repository itself: public, not archived, issues on, security reports on, and with releases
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
    hasSettings = !repoData.private && !repoData.archived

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

  if (!hasSettings) {
    findings.push({ check: 'security-reporting', outcome: 'skipped', message: 'GitHub Repo: GitHub only says this for a public repository that is not archived' })
  } else {
    try {
      const res = await fetcher(`${repoUrl}/private-vulnerability-reporting`, { headers })
      if (res.status !== 200) {
        await res.text()
        fail('security-reporting', `GitHub Repo: could not check private vulnerability reporting as ${describeGitHubApiError(res.status)}`, 'error')
      } else {
        const { enabled } = await res.json()
        if (enabled === true) {
          pass('security-reporting', 'GitHub Repo: private vulnerability reporting is enabled')
        } else if (enabled === false) {
          fail('security-reporting', `GitHub Repo: private vulnerability reporting is not enabled, so nobody can tell you about a security problem in private. Enable it in the [settings of your repository](https://github.com/${target.author}/${target.repo}/settings/security_analysis), under "Advanced Security". This needs no new version of the plugin`)
        } else {
          fail('security-reporting', 'GitHub Repo: could not read if private vulnerability reporting is enabled', 'error')
        }
      }
    } catch (e) {
      fail('security-reporting', `GitHub Repo: could not check private vulnerability reporting as ${handleError(e)}`, 'error')
    }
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
