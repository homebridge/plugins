/**
 * How many times each plugin was downloaded, from both places that the Homebridge UI installs from:
 *
 *   npm      It only gives the downloads of a period, so this keeps the total, and adds the new days to it.
 *   bundles  The files on the releases of this repo. npm does not see these downloads. The bundle job keeps the total of
 *            each release in `download-statistics.json`. This keeps how much it went up on each of the last 7 days.
 */

import { askAll } from './ask-npm.js'

const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_DAYS = 7
// npm has no downloads from before this day
const FIRST_DAY = '2015-01-10'
// npm needs some time to count. After this many days, the number of a day is ready
const NPM_READY_DAYS = 3
// The limits of npm. It can answer for many plugins at once, but not for those with a scope
const MANY = { plugins: 128, days: 365 }
const SCOPED = { plugins: 1, days: 540 }

const RELEASES = 'https://api.github.com/repos/homebridge/plugins/releases?per_page=100'
const STATISTICS = 'download-statistics.json'

function addDays(day, count) {
  return new Date(Date.parse(day) + count * DAY_MS).toISOString().slice(0, 10)
}

/** What to ask npm. A plugin that is new here starts at its first day, and the others where they stopped. */
function getQuestions(plugins, before, created, until) {
  const groups = new Map()
  for (const plugin of plugins) {
    const isScoped = plugin.startsWith('@')
    const first = isScoped
      ? created[plugin]
      : FIRST_DAY
    const from = before[plugin]
      ? addDays(before[plugin].until, 1)
      : first
    if (from) {
      const start = from < FIRST_DAY
        ? FIRST_DAY
        : from
      const key = `${isScoped} ${start}`
      const group = groups.get(key) ?? {
        start,
        limit: isScoped
          ? SCOPED
          : MANY,
        names: [],
      }
      group.names.push(plugin)
      groups.set(key, group)
    }
  }

  return [
    ...groups.values(),
  ].flatMap(({ start: from, limit, names }) => {
    const questions = []
    for (let i = 0; i < names.length; i += limit.plugins) {
      for (let start = from; start <= until; start = addDays(start, limit.days)) {
        const last = addDays(start, limit.days - 1)
        questions.push({
          names: names.slice(i, i + limit.plugins),
          start,
          end: last < until
            ? last
            : until,
        })
      }
    }
    return questions
  })
}

/**
 * The total of npm for each plugin, and the last day in it.
 *
 * `created` has the first day of the plugins with a scope, as npm wants a request for each of them.
 * If one part of a plugin has no answer, all of it waits for the next time, so a total never misses a period.
 */
export async function getNpmDownloads(plugins, before, created, today, { wait } = {}) {
  const until = addDays(today, -NPM_READY_DAYS)
  const questions = getQuestions(plugins, before, created, until)
  const answers = await askAll(
    questions.map(({ names, start, end }) =>
      `https://api.npmjs.org/downloads/point/${start}:${end}/${names.map(encodeURIComponent).join(',')}`),
    x => x,
    { wait },
  )

  const totals = {}
  const incomplete = new Set()
  questions.forEach(({ names, start, end }, index) => {
    for (const name of names) {
      const answer = names.length === 1
        ? answers[index]
        : answers[index]?.[name]
      // npm makes a period shorter without an error when it is too long
      if (!Number.isInteger(answer?.downloads) || answer.start !== start || answer.end !== end) {
        incomplete.add(name)
        continue
      }
      totals[name] = (totals[name] ?? before[name]?.total ?? 0) + answer.downloads
    }
  })
  return Object.fromEntries(plugins
    .map(name => [
      name,
      Object.hasOwn(totals, name) && !incomplete.has(name)
        ? { total: totals[name], until }
        : before[name],
    ])
    .filter(([, npm]) => npm))
}

/** The bundle downloads of each plugin in all releases together. */
export function sumBundles(statistics) {
  // Some old files are in the statistics of two releases. They have the same time, and are the same file
  const files = new Map()
  for (const plugins of statistics) {
    for (const [plugin, { versions }] of Object.entries(plugins)) {
      const counts = files.get(plugin) ?? new Map()
      for (const [version, { created, downloadCount }] of Object.entries(versions)) {
        const key = `${version} ${created}`
        counts.set(key, Math.max(downloadCount, counts.get(key) ?? 0))
      }
      files.set(plugin, counts)
    }
  }
  return Object.fromEntries([...files].map(([plugin, counts]) => [
    plugin,
    [
      ...counts.values(),
    ].reduce((sum, count) => sum + count, 0),
  ]))
}

/**
 * Adds what is new since the last time. `seen` is the sum of all releases at that time.
 * So the total stays when an old release, with its statistics, is removed.
 */
export function addBundles(before, sum = 0, today) {
  if (!before) {
    return sum > 0
      ? { total: sum, seen: sum, days: {} }
      : undefined
  }
  const added = Math.max(0, sum - before.seen)
  const oldest = addDays(today, 1 - WEEK_DAYS)
  const days = Object.fromEntries(Object.entries(before.days).filter(([day]) => day >= oldest))
  if (added > 0) {
    days[today] = (days[today] ?? 0) + added
  }
  return { total: before.total + added, seen: sum, days }
}

/** Reads the statistics of all releases. It fails if one is missing, as its downloads would look new the next day. */
export async function readBundleStatistics(token) {
  const get = async (url, headers) => {
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(60_000),
    })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} for ${url}`)
    }
    return res.json()
  }
  const releases = await get(RELEASES, token && { authorization: `Bearer ${token}` })
  return Promise.all(releases
    .filter(({ assets }) => assets.some(x => x.name.endsWith('.tar.gz')))
    .map(({ tag_name: tag, assets }) => {
      const file = assets.find(x => x.name === STATISTICS)
      if (!file) {
        throw new Error(`${tag} has no ${STATISTICS}`)
      }
      // Without a new address each time, GitHub can give an older file
      return get(`${file.browser_download_url}?nonce=${Date.now()}`)
    }))
}

/** What the Homebridge UI needs: all downloads, and those of the bundles in the last week. npm gives its own week. */
export function describeDownloads(entry) {
  const week = Object.values(entry?.bundles?.days ?? {}).reduce((sum, count) => sum + count, 0)
  return {
    ...(entry?.npm && { downloads: entry.npm.total + (entry.bundles?.total ?? 0) }),
    ...(week > 0 && { bundleWeek: week }),
  }
}
