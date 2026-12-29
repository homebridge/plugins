/**
 * What the team knows about each plugin that asked for the checks. These files:
 *
 *   plugin-checks.json      The latest result of each plugin on the list. Only written by this script.
 *   plugin-holds.json       Plugins that a person stopped, and why. A hold wins from every result.
 *   plugin-code-reviews.json  Versions with a serious problem that was found by reading their code. Such a version is
 *                           not certified, whatever the checks say. A new version starts again without it.
 *   plugin-friendly-reviews.json  The newest version of each plugin whose code was read, with nothing serious found.
 *   accepted-findings.json  Findings that a person looked at and accepted. The same finding in the same files does
 *                           not stop the next version. The checks read this (`acceptFindings` in `levels.ts`).
 *                           An entry with a `reason` is a pass: the team does not ask this rule of the plugin.
 *   plugin-stars.json       The stars of the GitHub repo of each plugin. Only written by this script.
 *   plugin-downloads.json   The downloads of each plugin, from npm and of its bundles. Only written by this script.
 *
 * The workflows run it like this, and it can also be run by hand:
 *
 *   node scripts/plugin-records.js record <folder>
 *       Saves all reports (`levels.json` of the checks) in the folder. Plugins that are not on the list are left out.
 *       With EXPECTED, a JSON array of names, the report of its first plugin has to be in the folder `report-0`, and so
 *       on. So a plugin cannot give a result to another one.
 *   node scripts/plugin-records.js approve <report> <who> [issue]
 *       Puts the plugin on the list, accepts what the report says a person has to look at, and ends a hold.
 *   node scripts/plugin-records.js hold <plugin> <who> <reason> [issue]
 *   node scripts/plugin-records.js unhold <plugin>
 *   node scripts/plugin-records.js review-problem <plugin> <version> <who>
 *   node scripts/plugin-records.js review-fine <plugin> [version]
 *       Says that reading the code of a version found a serious problem, or takes that back. With a version, that version
 *       was read and is fine.
 *   node scripts/plugin-records.js reviews-fine <list>
 *       The same for many plugins at once: a JSON array such as ["homebridge-example@1.2.0"].
 *   node scripts/plugin-records.js give-pass <plugin> <rule> <who> <reason>
 *   node scripts/plugin-records.js end-pass <plugin> <rule>
 *       Lets a plugin pass one rule of the checks, or takes that back. The plugin is then checked again first.
 *   node scripts/plugin-records.js due <how many>
 *       Lists the plugins to check now, as a JSON array.
 *       After a new check, raise the number in `src/plugin-checks/checks-number.json`. Then this lists all plugins again,
 *       until each one has a result with that number.
 *   node scripts/plugin-records.js stars
 *       Reads the stars of all plugins on the list. Needs GITHUB_TOKEN.
 *   node scripts/plugin-records.js downloads
 *       Adds the new downloads of all plugins on the list. Uses GITHUB_TOKEN when set.
 *
 * It writes its result as JSON to stdout, and to RESULT_FILE when set.
 */

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import { askNpm } from './ask-npm.js'
import { addBundles, getNpmDownloads, readBundleStatistics, sumBundles } from './plugin-downloads.js'
import { askGitHub, getRepo, getStars, updateStars } from './plugin-stars.js'
import { PLUGIN_NAME, RequestError } from './request-form.js'

const RESULTS = [
  'passed',
  'failed',
  'needs-person',
  'unfinished',
]
const VERSION = /^\d+\.\d+\.\d[\w.+-]*$/
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const MAX_REASON = 500
const CHECKS_JSON = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../src/plugin-checks/checks-number.json'), 'utf8'))
/** Goes up when there is a new check, or a stricter one. Each result keeps the number that it was made with. */
export const CHECKS_NUMBER = CHECKS_JSON.number
/** Every rule that needs an answer. A plugin can get a pass for most of them. */
const RULES = CHECKS_JSON.checks
/** Warnings that a plugin has to solve before it gets on the list. */
const NEW_MUST_FIX = CHECKS_JSON.newMustFix
/** What users see: a few lines, each with some of the checks. */
const CHECK_LIST = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../src/plugin-checks/check-list.json'), 'utf8'))
/** The first results have no number yet. */
const numberOf = result => result?.checks ?? 1

/** The report was made next to the code of the plugin, so only take what has the right shape. */
export function readReport(value) {
  const isText = text => typeof text === 'string'
  const isFindings = list => Array.isArray(list)
    && list.every(x => isText(x?.check) && (x.where === undefined || (Array.isArray(x.where) && x.where.every(isText))))
  if (!PLUGIN_NAME.test(value?.plugin ?? '')
    || !RESULTS.includes(value.result)
    || !isText(value.date)
    // A number that is too high would mean that the plugin is never tested again
    || !(value.checks === undefined || (Number.isInteger(value.checks) && value.checks >= 1 && value.checks <= CHECKS_NUMBER))
    || !(VERSION.test(value.version) || (value.version === '' && value.result !== 'passed'))
    || ![value.mustFix, value.needsPerson, value.warnings].every(isFindings)) {
    throw new RequestError('The result of the checks could not be read.')
  }
  return value
}

/** What a plugin that is not on the list yet has to fix, although it passed. */
export function findNewMustFix(report) {
  return report.warnings.filter(x => NEW_MUST_FIX.includes(x.check))
}

function unique(list) {
  return [
    ...new Set(list),
  ].toSorted()
}

/**
 * Saves a report in the entry of a plugin.
 *
 * A version keeps the result it got first, as nothing in it can change. Only the warnings can. It gets a new result when
 * our checks have changed since then. `again` is for when someone asked for a new check of the same version. An entry
 * with `recheck` also gets one, as the team changed what it asks of the plugin at that time. A check from before that
 * can still be on its way.
 *
 * `change` is the new result when the author or the team has to know about it.
 */
export function recordReport(entry, report, { again = false } = {}) {
  // It says nothing about the plugin. It stays due, so the next run tries again
  if (report.result === 'unfinished') {
    return { entry, change: null }
  }
  const { recheck, ...rest } = entry
  const isAnswer = !!recheck && report.date > recheck
  const seen = {
    ...rest,
    ...(recheck && !isAnswer && { recheck }),
    checked: report.date,
    warnings: unique(report.warnings.map(x => x.check)),
    noAnswer: unique([
      ...report.noAnswer ?? [],
      ...report.needsPerson.map(x => x.check),
    ]),
  }
  const sameVersion = entry.last?.version === report.version
  if (sameVersion && !again && !isAnswer && numberOf(report) <= numberOf(entry.last)) {
    return { entry: seen, change: null }
  }

  const problems = unique((report.result === 'failed'
    ? report.mustFix
    : report.needsPerson).map(x => x.check))
  const last = {
    version: report.version,
    checks: numberOf(report),
    date: report.date,
    result: report.result,
    problems,
  }
  return {
    entry: {
      ...seen,
      last,
      ...(report.result === 'passed' && {
        passed: {
          version: report.version,
          checks: numberOf(report),
          date: report.date,
        },
      }),
    },
    // The same version with the same problems is no news, also when there are new checks
    change: report.result === entry.last?.result
      && (report.result === 'passed' || (sameVersion && !again && String(problems) === String(entry.last.problems)))
      ? null
      : report.result,
  }
}

/** Adds what a person has just looked at to the findings that were accepted before. */
export function acceptReport(accepted, report, who, date) {
  const result = accepted.map(x => ({ ...x }))
  for (const { check, where = [] } of report.needsPerson) {
    const before = result.find(x => x.check === check && x.where)
    if (before) {
      Object.assign(before, {
        where: unique([
          ...before.where,
          ...where,
        ]),
        by: who,
        date,
      })
    } else {
      result.push({
        check,
        where: unique(where),
        by: who,
        date,
      })
    }
  }
  return result
}

/**
 * The plugins to check: first the ones where the team changed what it asks, then all with a new version, then the ones
 * with a result from before the newest checks, then the ones that were not looked at for a week.
 */
export function choosePlugins(records, latest, limit, now = Date.now(), number = CHECKS_NUMBER) {
  const names = Object.keys(records)
  const isAsked = name => latest[name] && records[name].recheck
  const isNew = name => latest[name] && !isAsked(name) && latest[name] !== records[name].last?.version
  const checked = name => Date.parse(records[name].checked) || 0
  const others = names
    .filter(name => latest[name] && !isAsked(name) && !isNew(name))
    .toSorted((a, b) => checked(a) - checked(b))
  const isOutdated = name => numberOf(records[name].last) < number
  return [
    ...names.filter(isAsked),
    ...names.filter(isNew),
    ...others.filter(isOutdated),
    ...others.filter(name => !isOutdated(name) && now - checked(name) > WEEK_MS),
  ].slice(0, limit)
}

/** A failed result from before `noAnswer` was saved. Each plugin gets a new check within a week */
function guessNoAnswer({ result, problems }) {
  if (result !== 'failed') {
    return []
  }
  const didNotRun = problems.includes('installs') || problems.includes('loads')
  return CHECK_LIST
    .filter(({ id }) => [
      'safe',
      'open',
      ...(didNotRun
        ? ['start', 'crash']
        : []),
    ].includes(id))
    .flatMap(x => x.checks)
}

/**
 * The lines of the list that are not fine, for the newest version that was checked. A line has the colour of its worst
 * check: `failed`, then `warning`, then `unknown`, which is for a check without an answer.
 */
export function describeList(entry, review, fine) {
  const { version, result, problems } = entry.last
  const noAnswer = [
    ...entry.noAnswer ?? guessNoAnswer(entry.last),
    ...(result === 'needs-person'
      ? problems
      : []),
  ]
  const failed = result === 'failed'
    ? problems
    : []
  const isFine = fine?.version === version
  const isProblem = hasReviewProblem(entry, review)
  const states = CHECK_LIST.map(({ id, checks }) => {
    if (id === 'review') {
      return [
        id,
        isProblem
          ? 'failed'
          : isFine
            ? undefined
            : 'unknown',
      ]
    }
    const has = list => checks.some(x => list?.includes(x))
    return [
      id,
      has(failed)
        ? 'failed'
        : has(entry.warnings)
          ? 'warning'
          : has(noAnswer)
            ? 'unknown'
            : undefined,
    ]
  })
  return Object.fromEntries(states.filter(([, state]) => state))
}

/** A review is about one version, so it says nothing about the next one. */
function hasReviewProblem(entry, review) {
  return !!review && review.version === entry?.last?.version
}

/** What the Homebridge UI needs to know about the checks of a plugin. */
export function describeForUi(entry, hold, review, fine) {
  // A short word for each result, as every Homebridge UI downloads this file
  const warn = [
    ...(hold
      ? ['held']
      : []),
    ...(entry?.warnings ?? []).map(x => ({
      'not-deprecated': 'deprecated',
      'not-archived': 'archived',
      'recent-version': 'old',
      'no-critical-vulnerabilities': 'security',
      'no-high-vulnerabilities': 'security',
      'node-versions': 'node',
      'licence': 'licence',
      'issues-enabled': 'issues',
      'transport-keywords': 'transport',
      'github-version': 'github',
      'clean-shutdown': 'slow-stop',
      'name-setting': 'settings',
      'schema-required-list': 'settings',
      'homepage': 'details',
      'bugs-url': 'details',
      'extra-keywords': 'details',
      'github-releases': 'details',
    })[x]).filter(Boolean),
  ]
  const day = date => date.slice(0, 10)
  const last = hasReviewProblem(entry, review)
    ? {
        ...entry.last,
        result: 'failed',
        problems: unique([
          ...entry.last.problems,
          'code-review',
        ]),
      }
    : entry?.last
  return {
    ...(last && {
      check: {
        version: last.version,
        date: day(last.date),
        // Waiting for a person is not a problem with the plugin, so then there is no answer yet
        ...((hold || last.result !== 'needs-person') && { ok: !hold && last.result === 'passed' }),
        ...(last.problems.length && { why: last.problems }),
      },
      list: describeList(entry, review, fine),
    }),
    ...(hold && { hold: hold.reason }),
    // Nobody knows if an older version would also pass the newest checks
    ...(entry?.passed && !hold && entry.passed.version !== last?.version && numberOf(entry.passed) >= numberOf(last) && {
      passed: {
        version: entry.passed.version,
        date: day(entry.passed.date),
      },
    }),
    ...(entry?.forkOf && { forkOf: entry.forkOf }),
    ...(entry?.forkNote && { forkNote: entry.forkNote }),
    ...(warn.length && {
      warn: [
        ...new Set(warn),
      ],
    }),
  }
}

function read(file) {
  return fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, 'utf8'))
    : {}
}
function write(file, data) {
  return fs.writeFileSync(file, `${JSON.stringify(Object.fromEntries(Object.entries(data).toSorted(([a], [b]) => a < b
    ? -1
    : 1)), null, 2)}\n`)
}

const CHECKS_FILE = 'plugin-checks.json'
const HOLDS_FILE = 'plugin-holds.json'
const REVIEWS_FILE = 'plugin-code-reviews.json'
const FINE_FILE = 'plugin-friendly-reviews.json'
const ACCEPTED_FILE = 'accepted-findings.json'
const STARS_FILE = 'plugin-stars.json'
const DOWNLOADS_FILE = 'plugin-downloads.json'

/** Why the plugin is on hold, if it is. Users see this. */
export function readHold(plugin) {
  const holds = read(HOLDS_FILE)
  return Object.hasOwn(holds, plugin)
    ? holds[plugin].reason
    : undefined
}

/** If a serious problem was found by reading the code of this version. */
export function readReviewProblem(plugin, version) {
  const reviews = read(REVIEWS_FILE)
  return Object.hasOwn(reviews, plugin) && reviews[plugin].version === version
}

/** All plugins on the list. Verified and scoped plugins are on it too, also before their first check. */
export function readRecords() {
  const records = read(CHECKS_FILE)
  const scoped = Object.keys(read('plugin-authors.json')).filter(x => x.startsWith('@homebridge-plugins/'))
  for (const name of [
    ...Object.values(read('verified-plugins.json')),
    ...scoped,
  ]) {
    records[name] ??= {}
  }
  // The Homebridge UI itself is not a normal plugin, so most checks do not fit it
  delete records['homebridge-config-ui-x']
  return records
}

function checkName(plugin) {
  if (!PLUGIN_NAME.test(plugin ?? '')) {
    throw new RequestError('The plugin name is not valid.')
  }
}

/** What a person wrote about a decision, on one line. Everyone can read it. */
function readReason(reason) {
  const text = (reason ?? '').replace(/\s+/g, ' ').trim()
  return text.length > MAX_REASON
    ? `${text.slice(0, MAX_REASON)}…`
    : text
}

function checkRule(rule) {
  if (!RULES.includes(rule)) {
    throw new RequestError(`There is no rule \`${rule}\`. The names are in \`src/plugin-checks/checks-number.json\`.`)
  }
}

/** Saves the passes of a plugin, and asks for a new check. A plugin that is not on the list yet needs `/check`. */
function savePasses(plugin, change) {
  const accepted = read(ACCEPTED_FILE)
  const after = change(Object.hasOwn(accepted, plugin)
    ? accepted[plugin]
    : [])
  if (after.length) {
    accepted[plugin] = after
  } else {
    delete accepted[plugin]
  }
  write(ACCEPTED_FILE, accepted)

  const records = readRecords()
  const listed = Object.hasOwn(records, plugin)
  if (listed) {
    records[plugin].recheck = new Date().toISOString()
    write(CHECKS_FILE, records)
  }
  return { plugin, listed }
}

function issueOf(issue) {
  return /^[1-9]\d*$/.test(issue ?? '')
    ? {
        issue: Number(issue),
      }
    : {}
}

const commands = {
  async record(folder) {
    const records = readRecords()
    const expected = process.env.EXPECTED && JSON.parse(process.env.EXPECTED)
    const changes = []
    const files = fs.readdirSync(folder, { recursive: true }).filter(x => x.endsWith('.json')).toSorted()
    for (const file of files) {
      let report
      try {
        report = readReport(JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8')))
        // GitHub makes no folder for a report when it is the only one. If more were expected, it can be from any job
        const from = expected?.length === 1 && path.dirname(file) === '.'
          ? 'report-0'
          : path.dirname(file)
        if (expected && from !== `report-${expected.indexOf(report.plugin)}`) {
          throw new RequestError(`it says that it is about ${report.plugin}`)
        }
      } catch (e) {
        // One bad file must not stop the others
        console.error(`${file}: ${e.message}`)
        continue
      }
      if (!Object.hasOwn(records, report.plugin)) {
        continue
      }
      const { entry, change } = recordReport(records[report.plugin], report, { again: process.env.AGAIN === 'true' })
      records[report.plugin] = entry
      if (change) {
        changes.push({
          plugin: report.plugin,
          version: report.version,
          result: change,
          issue: entry.issue,
          file,
        })
      }
    }
    write(CHECKS_FILE, records)
    return { changes }
  },

  async approve(file, who, issue) {
    const report = readReport(JSON.parse(fs.readFileSync(file, 'utf8')))
    const { plugin, version } = report
    if (report.result === 'failed') {
      throw new RequestError('The latest check found a problem that has to be fixed first.')
    }
    if (report.result === 'unfinished') {
      throw new RequestError('The latest check did not finish. Comment `/check` to run it again.')
    }
    const records = readRecords()
    const added = !Object.hasOwn(records, plugin)
    if (added && findNewMustFix(report).length) {
      throw new RequestError('This plugin is new, so the points under "Should be fixed" have to be fixed first. The team can also give it a pass for a rule.')
    }
    const now = new Date().toISOString()
    if (report.needsPerson.length) {
      const accepted = read(ACCEPTED_FILE)
      accepted[plugin] = acceptReport(accepted[plugin] ?? [], report, who, now)
      write(ACCEPTED_FILE, accepted)
    }

    const { forkOf, forkNote } = report
    records[plugin] = recordReport({
      ...records[plugin],
      ...issueOf(issue),
      ...(forkOf && { forkOf }),
      ...(forkNote && { forkNote }),
    }, { ...report, result: 'passed', needsPerson: [] }, { again: true }).entry
    write(CHECKS_FILE, records)

    const holds = read(HOLDS_FILE)
    const held = Object.hasOwn(holds, plugin)
    if (held) {
      delete holds[plugin]
      write(HOLDS_FILE, holds)
    }
    await commands['review-fine'](plugin, version)
    return { plugin, version, added, held }
  },

  async hold(plugin, who, reason, issue) {
    checkName(plugin)
    const text = readReason(reason)
    if (!text) {
      throw new RequestError('A hold needs a reason. Write it in a comment first, then add the label again.')
    }
    const holds = read(HOLDS_FILE)
    holds[plugin] = {
      reason: text,
      by: who,
      date: new Date().toISOString(),
      ...issueOf(issue),
    }
    write(HOLDS_FILE, holds)
    return { plugin, reason: holds[plugin].reason }
  },

  async unhold(plugin) {
    checkName(plugin)
    const holds = read(HOLDS_FILE)
    const held = Object.hasOwn(holds, plugin)
    delete holds[plugin]
    write(HOLDS_FILE, holds)
    return { plugin, held }
  },

  'review-problem': async function (plugin, version, who) {
    checkName(plugin)
    // The review can take longer than the next check
    if (readRecords()[plugin]?.last?.version !== version) {
      throw new RequestError(`Version ${version} is not the latest version that was checked.`)
    }
    const reviews = read(REVIEWS_FILE)
    reviews[plugin] = {
      version,
      by: who,
      date: new Date().toISOString(),
    }
    write(REVIEWS_FILE, reviews)
    // It cannot be both
    const fine = read(FINE_FILE)
    if (fine[plugin]?.version === version) {
      delete fine[plugin]
      write(FINE_FILE, fine)
    }
    return { plugin, version }
  },

  'review-fine': async function (plugin, version) {
    checkName(plugin)
    if (version) {
      if (!VERSION.test(version)) {
        throw new RequestError('The version is not valid.')
      }
      const fine = read(FINE_FILE)
      fine[plugin] = {
        version,
        date: new Date().toISOString(),
      }
      write(FINE_FILE, fine)
    }
    const reviews = read(REVIEWS_FILE)
    if (Object.hasOwn(reviews, plugin)) {
      delete reviews[plugin]
      write(REVIEWS_FILE, reviews)
    }
    return { plugin }
  },

  'reviews-fine': async function (list) {
    let plugins
    try {
      plugins = JSON.parse(list).map(x => [
        x.slice(0, x.lastIndexOf('@')),
        x.slice(x.lastIndexOf('@') + 1),
      ])
    } catch {
      throw new RequestError('The list has to be a JSON array, such as `["homebridge-example@1.2.0"]`.')
    }
    const records = readRecords()
    const problems = read(REVIEWS_FILE)
    // The review can take longer than the next check. And a problem is only taken back one by one, by a person
    const saved = plugins.filter(([plugin, version]) => PLUGIN_NAME.test(plugin)
      && Object.hasOwn(records, plugin) && records[plugin].last?.version === version
      && problems[plugin]?.version !== version)
    for (const [plugin, version] of saved) {
      await commands['review-fine'](plugin, version)
    }
    return { saved: saved.length, skipped: plugins.length - saved.length }
  },

  'give-pass': async function (plugin, rule, who, reason) {
    checkName(plugin)
    checkRule(rule)
    const text = readReason(reason)
    if (!text) {
      throw new RequestError('A pass needs a reason, as everyone can read why this plugin has one.')
    }
    return {
      ...savePasses(plugin, before => [
        ...before.filter(x => x.check !== rule || !x.reason),
        {
          check: rule,
          reason: text,
          by: who,
          date: new Date().toISOString(),
        },
      ]),
      rule,
      reason: text,
    }
  },

  'end-pass': async function (plugin, rule) {
    checkName(plugin)
    checkRule(rule)
    const isPass = x => x.check === rule && x.reason
    if (!(Object.hasOwn(read(ACCEPTED_FILE), plugin) && read(ACCEPTED_FILE)[plugin].some(isPass))) {
      throw new RequestError(`\`${plugin}\` has no pass for \`${rule}\`.`)
    }
    return {
      ...savePasses(plugin, before => before.filter(x => !isPass(x))),
      rule,
    }
  },

  async due(limit) {
    const records = readRecords()
    // npm has a small file with only the versions
    const latest = await askNpm(Object.keys(records), x => x.version)
    return {
      plugins: choosePlugins(records, latest, Number(limit) || 100),
    }
  },

  async stars() {
    const plugins = Object.keys(readRecords())
    const folders = read('plugin-changelogs.json')
    const repos = await askNpm(plugins, x => getRepo(x.repository, folders[x.name]), { full: true })
    const found = Object.fromEntries(Object.entries(repos).filter(([, repo]) => repo))
    const stars = await getStars(found, askGitHub)
    // Without a GitHub address there are no stars, also when there was one before
    for (const name of Object.keys(repos)) {
      if (!repos[name]) {
        stars[name] = null
      }
    }
    const after = updateStars(read(STARS_FILE), plugins, stars)
    write(STARS_FILE, after)
    return {
      plugins: plugins.length,
      withStars: Object.keys(after).length,
      withoutAnswer: plugins.filter(name => !Object.hasOwn(stars, name)).length,
    }
  },

  async downloads() {
    const today = new Date().toISOString().slice(0, 10)
    const plugins = Object.keys(readRecords())
    const before = read(DOWNLOADS_FILE)
    const npmBefore = Object.fromEntries(Object.entries(before).map(([name, { npm }]) => [name, npm]))
    const newScoped = plugins.filter(name => name.startsWith('@') && !npmBefore[name])
    const [npm, sums] = await Promise.all([
      askNpm(newScoped, (_, { time }) => time.created.slice(0, 10), { full: true })
        .then(created => getNpmDownloads(plugins, npmBefore, created, today)),
      readBundleStatistics(process.env.GITHUB_TOKEN).then(sumBundles).catch((e) => {
        console.error(`Could not read the statistics of the bundles as ${e.message}`)
      }),
    ])
    write(DOWNLOADS_FILE, Object.fromEntries(plugins.map((name) => {
      const bundles = sums
        ? addBundles(before[name]?.bundles, sums[name], today)
        : before[name]?.bundles
      return [
        name,
        {
          ...(npm[name] && { npm: npm[name] }),
          ...(bundles && { bundles }),
        },
      ]
    })))
    return {
      plugins: plugins.length,
      withNpm: Object.keys(npm).length,
      bundlesRead: !!sums,
    }
  },
}

async function main() {
  const [name, ...args] = process.argv.slice(2)
  let result
  try {
    if (!Object.hasOwn(commands, name ?? '')) {
      throw new RequestError(`Use one of: ${Object.keys(commands).join(', ')}`)
    }
    result = {
      ok: true,
      ...await commands[name](...args),
    }
  } catch (e) {
    if (!(e instanceof RequestError)) {
      console.error(e)
    }
    result = {
      ok: false,
      error: e instanceof RequestError
        ? e.message
        : 'There was an unexpected error; see the workflow log.',
    }
    process.exitCode = 1
  }
  console.log(JSON.stringify(result, null, 2))
  if (process.env.RESULT_FILE) {
    fs.writeFileSync(process.env.RESULT_FILE, JSON.stringify(result))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  await main()
}
