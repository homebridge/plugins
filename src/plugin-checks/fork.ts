import type { Fetch } from './github-repo.js'
import type { Finding } from './workspace/findings.js'

import { Buffer } from 'node:buffer'

import { describeGitHubApiError, githubHeaders, handleError, repoApiUrl } from './github-repo.js'

export interface ForkTarget {
  // The npm name and `pluginAlias` of the plugin that is checked
  name: string
  pluginAlias: string
  author: string
  repo: string
}

// A repository made from this is a new plugin, not a changed copy of one
const TEMPLATE = 'homebridge/homebridge-plugin-template'
const SOURCE_FILE = /\.[cm]?[jt]sx?$/
// With fewer changed lines of code than this, a person decides whether it is a plugin of its own
const FEW_LINES = 20

/**
 * The checks for a fork: a plugin that is based on another one.
 *
 * Only GitHub is asked what the original is, so copies that were not made with its fork button are not found.
 */
export async function checkFork(
  target: ForkTarget,
  renamed: Array<{ from: string, to: string }>,
  token: string,
  fetcher: Fetch = globalThis.fetch as unknown as Fetch,
): Promise<Finding[]> {
  const headers = githubHeaders(token)
  const both = (outcome: Finding['outcome'], message: string): Finding[] => [
    { check: 'fork-alias', outcome, message },
    { check: 'fork-differs', outcome, message },
  ]
  const get = async (url: string): Promise<any> => {
    const res = await fetcher(url, { headers })
    if (res.status === 200) {
      return await res.json()
    }
    await res.text()
    if (res.status === 404) {
      return null
    }
    throw new Error(describeGitHubApiError(res.status))
  }
  const readJson = async (url: string): Promise<any> => {
    const file = await get(url)
    try {
      return JSON.parse(Buffer.from(file.content, 'base64').toString())
    } catch {
      return null
    }
  }

  try {
    const repo = await get(repoApiUrl(target.author, target.repo))
    const parent = repo?.parent
    if (!parent || parent.full_name === TEMPLATE) {
      return both('skipped', 'GitHub does not list the plugin as a fork')
    }

    const parentUrl = repoApiUrl(parent.owner.login, parent.name)
    const parentName = (await readJson(`${parentUrl}/contents/package.json`))?.name
    // A plugin that moved to another repository or npm name is still the same plugin, so it keeps its alias
    if (parentName && (parentName === target.name || isRenamed(parentName, target.name, renamed))) {
      return both('skipped', `This is the same plugin as \`${parentName}\`, which moved`)
    }

    const [schema, comparison] = await Promise.all([
      readJson(`${parentUrl}/contents/config.schema.json`),
      get(`${parentUrl}/compare/${encodeURIComponent(parent.default_branch)}...${encodeURIComponent(target.author)}:${encodeURIComponent(repo.default_branch)}`),
    ])
    const original = `[\`${parentName ?? parent.full_name}\`](https://github.com/${parent.full_name})`
    return [
      compareAlias(schema?.pluginAlias, target.pluginAlias, original),
      compareCode(comparison, original),
    ]
  } catch (e) {
    return both('error', `Fork: could not compare it with the original as ${handleError(e)}`)
  }
}

function isRenamed(from: string, to: string, renamed: Array<{ from: string, to: string }>): boolean {
  // A plugin can move more than once
  const seen = new Set([from])
  for (const name of seen) {
    renamed.filter(x => x.from === name).forEach(x => seen.add(x.to))
  }
  return seen.has(to)
}

function compareAlias(theirs: unknown, ours: string, original: string): Finding {
  const check = 'fork-alias'
  if (typeof theirs !== 'string' || !ours) {
    return { check, outcome: 'skipped', message: `Fork: there is no \`pluginAlias\` to compare with ${original}` }
  }
  return theirs === ours
    ? { check, outcome: 'problem', message: `Fork: the \`pluginAlias\` \`${ours}\` is the same as in ${original}. Homebridge gives an error when a user has both plugins, so a fork needs its own` }
    : { check, outcome: 'pass', message: `Fork: the \`pluginAlias\` is different from ${original}` }
}

function compareCode(comparison: any, original: string): Finding {
  const check = 'fork-differs'
  if (!Array.isArray(comparison?.files)) {
    return { check, outcome: 'skipped', message: `Fork: GitHub could not compare the code with ${original}` }
  }
  const lines = comparison.files
    .filter((file: any) => SOURCE_FILE.test(file.filename))
    .reduce((total: number, file: any) => total + file.changes, 0)
  return lines < FEW_LINES
    ? {
        check,
        outcome: 'problem',
        message: `Fork: only ${lines} lines of code are different from ${original}`,
        where: [`${lines} lines`],
      }
    : { check, outcome: 'pass', message: `Fork: the code is different from ${original}` }
}
