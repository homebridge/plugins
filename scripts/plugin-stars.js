/**
 * How many stars the GitHub repo of each plugin has.
 *
 * The author writes the address of the repo in the plugin, so it can be the wrong one: a fork often still has the
 * address of the original. So the stars only count when the `package.json` in that repo has the name of the plugin.
 */

import process from 'node:process'

const RE_REPO = /github\.com[/:]([\w-]+)\/([\w.-]+)/
const RE_FOLDER = /^[\w.@-]+(?:\/[\w.@-]+)*$/
const REPOS_PER_QUERY = 50

/** The repo in the `repository` of a `package.json`, and the folder of the plugin in it. Not all authors give it. */
export function getRepo(repository, knownFolder = '') {
  const [, owner, name] = String(repository?.url ?? repository ?? '').match(RE_REPO) ?? []
  if (!owner) {
    return null
  }
  const folder = String(repository.directory ?? knownFolder).replace(/^\.?\/+|\/+$/g, '')
  return {
    owner,
    name: name.replace(/\.git$/, ''),
    file: RE_FOLDER.test(folder)
      ? `${folder}/package.json`
      : 'package.json',
  }
}

function hasName(text, plugin) {
  try {
    return JSON.parse(text).name === plugin
  } catch {
    return false
  }
}

/**
 * Asks GitHub for the stars of `repos`, which has the repo of each plugin.
 *
 * A plugin gets a number, or `null` when the repo is gone or is not of this plugin. Without an answer it is left out.
 */
export async function getStars(repos, ask) {
  const stars = {}
  const plugins = Object.keys(repos)
  for (let i = 0; i < plugins.length; i += REPOS_PER_QUERY) {
    const part = plugins.slice(i, i + REPOS_PER_QUERY)
    const fields = part.map((plugin, index) => {
      const { owner, name, file } = repos[plugin]
      return `r${index}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
        stargazerCount
        object(expression: ${JSON.stringify(`HEAD:${file}`)}) { ... on Blob { text } }
      }`
    })
    try {
      const { data, errors = [] } = await ask(`{ ${fields.join('\n')} }`)
      part.forEach((plugin, index) => {
        const repo = data?.[`r${index}`]
        if (repo) {
          stars[plugin] = hasName(repo.object?.text, plugin)
            ? repo.stargazerCount
            : null
        } else if (errors.some(x => x.type === 'NOT_FOUND' && x.path?.[0] === `r${index}`)) {
          stars[plugin] = null
        }
      })
    } catch (e) {
      console.error(`Could not ask GitHub for ${part.length} repos as ${e.message}`)
    }
  }
  return stars
}

/** The new list. A plugin without an answer today keeps its number, and a plugin that left the list goes. */
export function updateStars(before, plugins, stars) {
  return Object.fromEntries(plugins
    .map(plugin => [
      plugin,
      Object.hasOwn(stars, plugin)
        ? stars[plugin]
        : before[plugin],
    ])
    .filter(([, count]) => Number.isInteger(count)))
}

export async function askGitHub(query) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}` },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`)
  }
  return res.json()
}
