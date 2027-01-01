/**
 * What the request forms have in common: reading a field, and checking who made the request.
 * Everything in a request is untrusted.
 */

import fs from 'node:fs'
import process from 'node:process'

const DOWNLOAD_TIMEOUT_MS = 30_000

// Same rule Homebridge uses to recognise a plugin package
export const PLUGIN_NAME = /^(?:@[a-z0-9][\w.-]*\/)?homebridge-[a-z0-9][\w.-]*$/

// The message is shown on the issue
export class RequestError extends Error {}

// Returns the text under a `### <heading>` line, up to the next heading
export function getSection(body, heading) {
  const lines = body.replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex(line => line.trim().toLowerCase().startsWith(`### ${heading.toLowerCase()}`))
  if (start === -1) {
    return ''
  }
  const rest = lines.slice(start + 1)
  const end = rest.findIndex(line => /^#{2,3} /.test(line.trim()))
  return (end === -1
    ? rest
    : rest.slice(0, end)).join('\n').trim()
}

export function getPluginName(body) {
  const section = getSection(body, 'Plugin Name')
  const name = (section.split('\n').find(line => line.trim()) || '')
    .trim()
    .replace(/^`+|`+$/g, '')
    .toLowerCase()
  if (!PLUGIN_NAME.test(name)) {
    // Quoted back on the issue, so keep it short and unable to break out of the code span
    const found = name.replace(/`/g, '').slice(0, 80) || 'nothing'
    throw new RequestError(`Could not read a valid plugin name from the "Plugin Name" field (found \`${found}\`).`)
  }
  return name
}

/** The name that a plugin has now. A plugin can move more than once, and an old request keeps the name of before. */
export function getNewestName(plugin) {
  const moves = JSON.parse(fs.readFileSync('has-scope-plugins.json', 'utf8'))
  let name = plugin
  // Each move counts once, so a mistake in the file cannot keep this going
  for (let i = 0; i < moves.length; i++) {
    name = moves.find(x => x.from.toLowerCase() === name)?.to.toLowerCase() ?? name
  }
  return name
}

// The owner and name of the package's GitHub repository, from its npm `repository` field
function getRepo(repository) {
  const url = typeof repository === 'string'
    ? repository
    : repository?.url || ''
  const match = url.match(/github\.com[/:]([\w.-]+)\/([\w.-]+)/i) || url.match(/^(?:github:)?([\w.-]+)\/([\w.-]+)$/)
  return match
    ? {
        owner: match[1].toLowerCase(),
        name: match[2].replace(/\.git$/, ''),
      }
    : {}
}

// Asks GitHub something that the rules below need. For the members of an organization, a redirect means "not visible"
function askGitHub(address, redirect = 'manual') {
  return fetch(`https://api.github.com/${address}`, {
    headers: process.env.GITHUB_TOKEN
      ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
      : {},
    redirect,
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  })
}

/** If the team said that the requester develops this plugin: with a `/check` now, or with one before for the same plugin. */
export function isConfirmed(plugin) {
  return process.env.TEAM_CHECK === 'true' || process.env.CONFIRMED_PLUGIN === plugin
}

// Checks the package exists, and that the requester (ISSUE_AUTHOR) is its developer: the
// owner of its GitHub repo, an npm maintainer with the same username, a public member of
// the org that owns the repo, or the person with the most commits in it. Maintainers of
// this repo (AUTHOR_IS_MAINTAINER) may make requests for any plugin.
export async function checkRequester(plugin) {
  // Not a problem with the request, so the requester has nothing to change
  const tryLater = why => Object.assign(new RequestError(`Could not check \`${plugin}\` on npm (${why}); please try again later.`), { tryLater: true })
  let res
  try {
    res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(plugin)}/latest`, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    })
  } catch {
    throw tryLater('no answer')
  }
  if (res.status === 404) {
    throw new RequestError(`\`${plugin}\` was not found on npm. Please check the "Plugin Name" field.`)
  }
  if (!res.ok) {
    throw tryLater(`HTTP ${res.status}`)
  }
  const pkg = await res.json()

  const author = (process.env.ISSUE_AUTHOR || '').toLowerCase()
  if (process.env.AUTHOR_IS_MAINTAINER === 'true') {
    return 'a maintainer of this repo'
  }

  const { owner, name } = getRepo(pkg.repository)
  if (owner && owner === author) {
    return 'the owner of the plugin\'s repository'
  }
  const maintainers = (pkg.maintainers || []).map(m => String(m.name || '').toLowerCase())
  if (maintainers.includes(author)) {
    return 'an npm maintainer of the plugin'
  }
  if (owner) {
    const member = await askGitHub(`orgs/${encodeURIComponent(owner)}/members/${encodeURIComponent(author)}`)
    if (member.status === 204) {
      return `a member of ${owner}`
    }
    // Many people hide that they are a member. GitHub gives the most commits first. After a move to another owner, it
    // sends us from the old address to the new one
    const people = await askGitHub(`repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contributors?per_page=10`, 'follow')
    const main = people.status === 200 && (await people.json()).find(x => x.type === 'User')
    if (main && main.login.toLowerCase() === author) {
      return 'the main developer of the plugin\'s repository'
    }
  }

  if (isConfirmed(plugin)) {
    return 'the developer, as the Homebridge team confirmed'
  }

  throw new RequestError(`Could not confirm that @${process.env.ISSUE_AUTHOR} develops \`${plugin}\` `
    + `(repository owner: ${owner || 'unknown'}; npm maintainers: ${maintainers.join(', ') || 'none'}). `
    + 'Only the developer of a plugin can make this request. Are you the developer? Then write that here, and someone from the Homebridge team will look.')
}
