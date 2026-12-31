/**
 * What the team knows about each plugin of the "Certified by Homebridge" program. These files:
 *
 *   certified-program.json  Every plugin of the program, one entry each. Only written by scripts. A plugin that is not in
 *                           it did not ask to be certified.
 *   accepted-findings.json  Findings that a person looked at and accepted. The same finding in the same files does
 *                           not stop the next version. The checks read this (`acceptFindings` in `levels.ts`).
 *                           An entry with a `reason` is a pass: the team does not ask this rule of the plugin.
 *   plugin-stars.json       The stars of the GitHub repo of each plugin. Only written by this script.
 *   plugin-downloads.json   The downloads of each plugin, from npm and of its bundles. Only written by this script.
 *
 * An entry of `certified-program.json`:
 *
 *   applied      The day that the plugin came into the program
 *   verified     `true` when it was in the "Verified by Homebridge" program from before
 *   certified    The first day that it was certified. Not there when it never was
 *   issue        Its request
 *   forkOf       The plugin that it is based on, and `forkNote` says what is different
 *   version      The newest version that was checked
 *   checks       The number of the checks that this version was tested with
 *   tested       When that version got its result. Not there before the first one
 *   checked      When it was last looked at. The answer of some checks can change without a new version
 *   codeRead     The newest version whose code was read, with nothing serious found
 *   codeProblem  The version where reading the code found a serious problem. It stays until a newer version was read
 *   hold         Why a person stopped the plugin
 *   gone         Since when npm does not have it any more
 *   recheck      Since when it waits for a new test, as the team changed what it asks of this plugin
 *   noAnswer     Checks without an answer, whatever the reason
 *   open         What is not fine yet. **Empty means certified, and anything in it means not certified (yet).** Next to
 *                the names of the checks, it can have `first-check`, `code-review`, `on-hold` and `not-on-npm`
 *
 * The workflows run it like this, and it can also be run by hand:
 *
 *   node scripts/plugin-records.js record <folder>
 *       Saves all reports (`levels.json` of the checks) in the folder. Plugins that are not in the program are left out.
 *       With EXPECTED, a JSON array of names, the report of its first plugin has to be in the folder `report-0`, and so
 *       on. So a plugin cannot give a result to another one.
 *   node scripts/plugin-records.js approve <report> <who> [issue]
 *       Says that a person read the code, accepts what the report says a person has to look at, and ends a hold.
 *   node scripts/plugin-records.js apply <plugin> <issue>
 *       Takes a plugin into the program as soon as its developer asked for it. It then waits for its first checks.
 *   node scripts/plugin-records.js leave <issue>
 *       Takes the plugin of a request that was closed out of the program, when it was never certified.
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
 *   node scripts/plugin-records.js gone
 *       Looks which plugins npm does not have any more, and which ones are there again.
 *   node scripts/plugin-records.js stars
 *       Reads the stars of all plugins in the program. Needs GITHUB_TOKEN.
 *   node scripts/plugin-records.js downloads
 *       Adds the new downloads of all plugins in the program. Uses GITHUB_TOKEN when set.
 *
 * It writes its result as JSON to stdout, and to RESULT_FILE when set.
 */

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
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
/** When one of these finds something, someone on the team looks at it first. The author has to fix all others. */
const FOR_TEAM = CHECKS_JSON.person
/** The answer of these can change without a new version. */
const ANYTIME = CHECKS_JSON.anytime
/** What can be open, next to the checks. */
const FIRST_CHECK = 'first-check'
const CODE_REVIEW = 'code-review'
const ON_HOLD = 'on-hold'
const NOT_ON_NPM = 'not-on-npm'
/** The Homebridge UI itself is not a normal plugin, so most checks do not fit it. */
const HOMEBRIDGE_UI = 'homebridge-config-ui-x'
/** What users see: a few lines, each with some of the checks. */
const CHECK_LIST = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../src/plugin-checks/check-list.json'), 'utf8'))
/** A plugin that was never checked has no number. */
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
    || ![value.mustFix, value.needsPerson, value.hints ?? []].every(isFindings)) {
    throw new RequestError('The result of the checks could not be read.')
  }
  return value
}

const day = date => date.slice(0, 10)

function unique(list) {
  return [
    ...new Set(list),
  ].toSorted()
}

const FIELDS = [
  'applied',
  'verified',
  'certified',
  'issue',
  'forkOf',
  'forkNote',
  'version',
  'checks',
  'tested',
  'checked',
  'codeRead',
  'codeProblem',
  'hold',
  'gone',
  'recheck',
  'noAnswer',
  'open',
]

/** An entry without some of its fields. */
const without = (entry, ...fields) => Object.fromEntries(Object.entries(entry).filter(([x]) => !fields.includes(x)))

/** Fills in what follows from the rest of an entry. Every change of an entry ends with this, so `open` is always right. */
export function settle(entry, date = new Date().toISOString()) {
  const facts = [
    FIRST_CHECK,
    CODE_REVIEW,
    ON_HOLD,
    NOT_ON_NPM,
  ]
  const open = [
    ...(entry.tested
      ? [
          ...(entry.open ?? []).filter(x => !facts.includes(x)),
          ...(!entry.codeRead || entry.codeProblem
            ? [CODE_REVIEW]
            : []),
        ]
      : [FIRST_CHECK]),
    ...(entry.hold
      ? [ON_HOLD]
      : []),
    ...(entry.gone
      ? [NOT_ON_NPM]
      : []),
  ]
  const all = {
    ...entry,
    ...(!open.length && !entry.certified && {
      certified: day(date),
    }),
    open: unique(open),
  }
  // Always in the same order, as people read this file too
  return Object.fromEntries(FIELDS.filter(x => all[x] !== undefined).map(x => [x, all[x]]))
}

/** If the author has to do something about an open point. If not, the plugin waits for us. */
function isForAuthor(entry, point) {
  return point === CODE_REVIEW
    ? entry.codeProblem?.version === entry.version
    : ![...FOR_TEAM, FIRST_CHECK, ON_HOLD].includes(point)
}

/** `passed`, `failed` when the author has to do something, or `needs-person` when only the team does. */
function resultOf(entry) {
  const checks = entry.open?.filter(x => RULES.includes(x)) ?? []
  return !entry.tested
    ? undefined
    : checks.some(x => isForAuthor(entry, x))
      ? 'failed'
      : checks.length
        ? 'needs-person'
        : 'passed'
}

/**
 * Saves a report in the entry of a plugin.
 *
 * A version keeps the result it got first, as nothing in it can change. Only the answers of the `ANYTIME` checks can. It
 * gets a new result when our checks have changed since then. `again` is for when someone asked for a new check of the
 * same version. An entry with `recheck` also gets one, as the team changed what it asks of the plugin at that time. A
 * check from before that can still be on its way.
 *
 * A report that is older than the last one changes nothing.
 *
 * `change` is the new result when the author or the team has to know about it.
 */
export function recordReport(entry, report, { again = false } = {}) {
  // It says nothing about the plugin. It stays due, so the next run tries again
  if (report.result === 'unfinished') {
    return {
      entry: settle(entry, report.date),
      change: null,
    }
  }
  // A large run saves all its results at the end. Someone can have asked for a newer check of this plugin in that time
  if (entry.checked > report.date) {
    return {
      entry,
      change: null,
    }
  }
  // The checks installed it, so npm has it
  const { recheck, open = [], ...rest } = without(entry, 'gone')
  const isAnswer = !!recheck && report.date > recheck
  const sameVersion = entry.version === report.version
  const isOnlyLook = sameVersion && !again && !isAnswer && numberOf(report) <= numberOf(entry)
  const noAnswer = unique(report.noAnswer ?? [])
  const found = unique([
    ...report.mustFix,
    ...report.needsPerson,
  ].map(x => x.check))

  const after = settle({
    ...rest,
    ...(recheck && !isAnswer && { recheck }),
    checked: report.date,
    ...(!isOnlyLook && {
      version: report.version,
      checks: numberOf(report),
      tested: report.date,
      noAnswer: noAnswer.length
        ? noAnswer
        : undefined,
    }),
    open: isOnlyLook
      ? [
          // Without a new answer, the last one stays
          ...open.filter(x => !ANYTIME.includes(x) || noAnswer.includes(x)),
          ...found.filter(x => ANYTIME.includes(x)),
        ]
      : found,
  }, report.date)

  const result = resultOf(after)
  const points = x => String(x.open?.filter(y => RULES.includes(y)))
  return {
    entry: after,
    // The same version with the same problems is no news, also when there are new checks
    change: result === resultOf(entry)
      && (result === 'passed' || (sameVersion && !again && points(after) === points(entry)))
      ? null
      : result,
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
  const isNew = name => latest[name] && !isAsked(name) && latest[name] !== records[name].version
  const checked = name => Date.parse(records[name].checked) || 0
  const others = names
    .filter(name => latest[name] && !isAsked(name) && !isNew(name))
    .toSorted((a, b) => checked(a) - checked(b))
  const isOutdated = name => numberOf(records[name]) < number
  return [
    ...names.filter(isAsked),
    ...names.filter(isNew),
    ...others.filter(isOutdated),
    ...others.filter(name => !isOutdated(name) && now - checked(name) > WEEK_MS),
  ].slice(0, limit)
}

/**
 * The lines of the list that are not fine, for the newest version that was checked. `fix` is for the author, and `wait`
 * is for the team, or for a check without an answer.
 */
export function describeList(entry) {
  if (!entry.tested || !entry.open.length) {
    return {}
  }
  return Object.fromEntries(CHECK_LIST.map(({ id, checks }) => {
    // Nobody can install a plugin that is gone from npm
    const open = [
      ...checks,
      ...(id === 'install'
        ? [NOT_ON_NPM]
        : []),
    ].filter(x => entry.open.includes(x))
    return [
      id,
      open.some(x => isForAuthor(entry, x))
        ? 'fix'
        : open.length || checks.some(x => entry.noAnswer?.includes(x))
          ? 'wait'
          : undefined,
    ]
  }).filter(([, state]) => state))
}

/**
 * What the Homebridge UI needs to know about a plugin of the program. A plugin that is certified has an empty `open`.
 * `wait` has the open points that are not for the author.
 */
export function describeForUi(entry) {
  if (!entry) {
    return {}
  }
  const list = describeList(entry)
  const wait = entry.open.filter(x => !isForAuthor(entry, x))
  return {
    open: entry.open,
    ...(wait.length && { wait }),
    ...(entry.version && { version: entry.version }),
    ...(entry.checked && {
      checked: day(entry.checked),
    }),
    ...(Object.keys(list).length && { list }),
    ...(entry.hold && { hold: entry.hold.reason }),
    ...(entry.forkOf && { forkOf: entry.forkOf }),
    ...(entry.forkNote && { forkNote: entry.forkNote }),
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

const PROGRAM_FILE = 'certified-program.json'
const ACCEPTED_FILE = 'accepted-findings.json'
const STARS_FILE = 'plugin-stars.json'
const DOWNLOADS_FILE = 'plugin-downloads.json'

/** Saves which plugins npm does not have, and which ones it has. Without an answer, an entry stays as it is. */
export function updateGone(program, missing, found, date = new Date().toISOString()) {
  const changed = {
    gone: missing.filter(x => !program[x].gone),
    back: found.filter(x => program[x].gone),
  }
  for (const name of changed.gone) {
    program[name] = settle({
      ...program[name],
      gone: day(date),
    }, date)
  }
  for (const name of changed.back) {
    program[name] = settle(without(program[name], 'gone'), date)
  }
  return changed
}

/** Every plugin of the program. A co-maintained plugin comes into it by itself. */
export function readProgram() {
  const program = read(PROGRAM_FILE)
  for (const name of Object.keys(read('plugin-authors.json')).filter(x => x.startsWith('@homebridge-plugins/'))) {
    program[name] ??= settle({
      applied: day(new Date().toISOString()),
    })
  }
  return program
}

export function writeProgram(program) {
  write(PROGRAM_FILE, program)
}

/** The names of the plugins that can be checked. */
const checkable = program => Object.keys(program).filter(x => x !== HOMEBRIDGE_UI)

/** The entry of a plugin, for a change by a person. */
function findEntry(program, plugin) {
  checkName(plugin)
  if (!Object.hasOwn(program, plugin) || plugin === HOMEBRIDGE_UI) {
    throw new RequestError(`\`${plugin}\` is not in the program.`)
  }
  return program[plugin]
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

/** Saves the passes of a plugin, and asks for a new check. A plugin that is not in the program yet needs `/check`. */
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

  const program = readProgram()
  const listed = Object.hasOwn(program, plugin)
  if (listed) {
    program[plugin].recheck = new Date().toISOString()
    writeProgram(program)
  }
  return { plugin, listed }
}

/** Takes the plugins of a request out of the program, except `keep`, and says which ones. */
function takeOut(program, issue, keep) {
  // A co-maintained plugin is always in the program. A hold stays, so that a new request cannot end it
  const plugins = Object.keys(program).filter((x) => {
    const { verified, certified, hold } = program[x]
    return issue && program[x].issue === issue && x !== keep && !verified && !certified && !hold && !x.startsWith('@homebridge-plugins/')
  })
  for (const plugin of plugins) {
    delete program[plugin]
  }
  return plugins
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
    const program = readProgram()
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
      const { plugin, version } = report
      if (plugin === HOMEBRIDGE_UI || !Object.hasOwn(program, plugin)) {
        continue
      }
      const { entry, change } = recordReport(program[plugin], report, { again: process.env.AGAIN === 'true' })
      program[plugin] = entry
      if (change) {
        changes.push({
          plugin,
          version,
          result: change,
          issue: entry.issue,
          file,
        })
      }
    }
    writeProgram(program)
    return { changes }
  },

  async approve(file, who, issue) {
    const report = readReport(JSON.parse(fs.readFileSync(file, 'utf8')))
    const { plugin, version } = report
    if (report.result === 'failed') {
      throw new RequestError('The latest check found a problem that has to be fixed first. The team can also give the plugin a pass for a rule.')
    }
    if (numberOf(report) < CHECKS_NUMBER) {
      throw new RequestError('The checks have changed since the latest result. Comment `/check` to run them again.')
    }
    if (report.result === 'unfinished') {
      throw new RequestError('The latest check did not finish. Comment `/check` to run it again.')
    }
    const program = readProgram()
    // The automatic job does not write on the request, so the latest result there can be of an older version
    const { version: newest, checked } = program[plugin] ?? {}
    if (newest && newest !== version && checked > report.date) {
      throw new RequestError(`Version ${newest} was checked after this result of ${version}. Comment \`/check\` to see the newest result here first.`)
    }
    const now = new Date().toISOString()
    if (report.needsPerson.length) {
      const accepted = read(ACCEPTED_FILE)
      accepted[plugin] = acceptReport(accepted[plugin] ?? [], report, who, now)
      write(ACCEPTED_FILE, accepted)
    }

    const { forkOf, forkNote } = report
    const before = program[plugin] ?? {
      applied: day(now),
    }
    program[plugin] = recordReport({
      ...without(before, 'hold', 'codeProblem'),
      ...issueOf(issue),
      ...(forkOf && { forkOf }),
      ...(forkNote && { forkNote }),
      codeRead: version,
    }, { ...report, result: 'passed', needsPerson: [] }, { again: true }).entry
    writeProgram(program)
    return {
      plugin,
      version,
      added: !before.certified,
      held: !!before.hold,
    }
  },

  async apply(plugin, number) {
    const { issue } = issueOf(number)
    if (!issue || !PLUGIN_NAME.test(plugin) || plugin === HOMEBRIDGE_UI) {
      throw new RequestError('This needs the npm name of a plugin, and the number of its request.')
    }
    const program = readProgram()
    // The developer can correct the name in the request, and then the plugin of before did not apply
    takeOut(program, issue, plugin)
    const isNew = !Object.hasOwn(program, plugin)
    // A plugin that was never certified leaves the program with its request. If it is still there, that request is open,
    // so closing a second one must not take the plugin out
    const isSecond = takeOut({ ...program }, program[plugin]?.issue).includes(plugin)
    program[plugin] = settle({
      applied: day(new Date().toISOString()),
      ...program[plugin],
      ...(!isSecond && { issue }),
    })
    writeProgram(program)
    return { plugin, added: isNew }
  },

  async leave(number) {
    const program = readProgram()
    const plugins = takeOut(program, issueOf(number).issue)
    writeProgram(program)
    return { plugins }
  },

  async hold(plugin, who, reason, issue) {
    const program = readProgram()
    const entry = findEntry(program, plugin)
    const text = readReason(reason)
    if (!text) {
      throw new RequestError('A hold needs a reason. Write it in a comment first, then add the label again.')
    }
    program[plugin] = settle({
      ...entry,
      hold: {
        reason: text,
        by: who,
        date: new Date().toISOString(),
        ...issueOf(issue),
      },
    })
    writeProgram(program)
    return { plugin, reason: text }
  },

  async unhold(plugin) {
    const program = readProgram()
    const entry = findEntry(program, plugin)
    program[plugin] = settle(without(entry, 'hold'))
    writeProgram(program)
    return { plugin, held: !!entry.hold }
  },

  'review-problem': async function (plugin, version, who) {
    const program = readProgram()
    const entry = findEntry(program, plugin)
    // The review can take longer than the next check
    if (!version || entry.version !== version) {
      throw new RequestError(`Version ${version} is not the latest version that was checked.`)
    }
    program[plugin] = settle({
      // It cannot be both
      ...(entry.codeRead === version
        ? without(entry, 'codeRead')
        : entry),
      codeProblem: {
        version,
        by: who,
        date: new Date().toISOString(),
      },
    })
    writeProgram(program)
    return { plugin, version }
  },

  'review-fine': async function (plugin, version) {
    const program = readProgram()
    const entry = findEntry(program, plugin)
    if (version && !VERSION.test(version)) {
      throw new RequestError('The version is not valid.')
    }
    program[plugin] = settle({
      ...without(entry, 'codeProblem'),
      ...(version && { codeRead: version }),
    })
    writeProgram(program)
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
    const program = readProgram()
    // The review can take longer than the next check. And a problem is only taken back one by one, by a person
    const saved = plugins.filter(([plugin, version]) => PLUGIN_NAME.test(plugin)
      && Object.hasOwn(program, plugin) && VERSION.test(version) && program[plugin].version === version
      && program[plugin].codeProblem?.version !== version)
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
    const program = readProgram()
    // npm has a small file with only the versions
    const latest = await askNpm(checkable(program), x => x.version)
    return {
      plugins: choosePlugins(program, latest, Number(limit) || 100),
    }
  },

  async gone() {
    const program = readProgram()
    const look = async (names) => {
      const missing = []
      const found = await askNpm(names, () => true, {
        onMissing: x => missing.push(x),
      })
      return {
        missing,
        found: Object.keys(found),
      }
    }
    const first = await look(checkable(program))
    // A wrong answer of npm must not make a shield orange
    if (first.missing.length) {
      await sleep(60_000)
    }
    const second = await look(first.missing)
    const changed = updateGone(program, second.missing, [
      ...first.found,
      ...second.found,
    ])
    writeProgram(program)
    return changed
  },

  async stars() {
    const plugins = checkable(readProgram())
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
    const plugins = checkable(readProgram())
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

/** save-records.sh knows this number too */
const REFUSED = 3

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
    // A refusal is an answer for the person. After anything else, nothing is known
    process.exitCode = e instanceof RequestError
      ? REFUSED
      : 1
  }
  console.log(JSON.stringify(result, null, 2))
  if (process.env.RESULT_FILE) {
    fs.writeFileSync(process.env.RESULT_FILE, JSON.stringify(result))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  await main()
}
