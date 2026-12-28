import type { CheckId, Finding, Outcome } from './workspace/findings.js'

/**
 * How much a problem matters:
 * - `must`: the plugin does not pass
 * - `person`: someone on the team has to look at it first
 * - `warning`: users see it next to the result. It can start or stop without a new version of the plugin, so it is not
 *   part of the result of a version
 */
export type Level = 'must' | 'person' | 'warning'

interface Check {
  level: Level
  title: string
  // A `must` check that does not apply to every plugin. When any other one was skipped, the checks did not finish
  maySkip?: true
}

/**
 * Did you add a `must` or `person` check, or make one stricter? Then raise the number in `checks-number.json` by one, and
 * change its list. Only then are the plugins that were already checked tested again, and the new result counts at once.
 * Try the new check on all plugins first.
 */
export const CHECKS: Record<CheckId, Check> = {
  'installs': { level: 'must', title: 'It installs' },
  'licence': { level: 'must', title: 'It has a licence' },
  'keyword': { level: 'must', title: 'It has the `homebridge-plugin` keyword, which Homebridge needs to load it' },
  'no-install-scripts': { level: 'must', title: 'It runs no script when it is installed' },
  'node-versions': { level: 'must', title: 'It supports Node 22, 24 and 26' },
  'homebridge-version': { level: 'must', title: 'It supports the current Homebridge version' },
  'loads': { level: 'must', title: 'Homebridge can load its code' },
  'no-bundled-homebridge': { level: 'must', title: 'It does not bring its own copy of Homebridge' },
  'schema-exists': { level: 'must', title: 'It has a settings screen' },
  'schema-valid': { level: 'must', title: 'The settings screen is valid' },
  'schema-required-list': { level: 'must', title: '`required` is a list in the settings screen' },
  'plugin-alias': { level: 'must', title: 'The settings screen has a `pluginAlias`' },
  'alias-matches-code': { level: 'must', title: 'The `pluginAlias` matches the code', maySkip: true },
  'platform-plugin': { level: 'must', title: 'It is a platform plugin' },
  'starts-without-settings': { level: 'must', title: 'Homebridge starts when the plugin has no settings' },
  'starts-with-settings': { level: 'must', title: 'Homebridge starts when the plugin has settings' },
  'survives-network-failure': { level: 'must', title: 'It does not crash without a network or internet', maySkip: true },
  'survives-wrong-settings': { level: 'must', title: 'It does not crash when a setting is wrong', maySkip: true },
  'no-secrets-in-log': { level: 'must', title: 'It does not write passwords or keys to the log', maySkip: true },
  'frees-port': { level: 'must', title: 'It does not keep a port in use after a restart', maySkip: true },
  'source-public': { level: 'must', title: 'Its source code is public on GitHub' },
  'issues-enabled': { level: 'must', title: 'Users can report issues on GitHub' },
  'homepage': { level: 'must', title: 'It has a `homepage`' },
  'bugs-url': { level: 'must', title: 'It has a `bugs.url`' },
  'extra-keywords': { level: 'must', title: 'It has more keywords, so users can find it' },
  'transport-keywords': { level: 'must', title: 'It has the `supports-hap` or `supports-matter` keyword' },
  'name-setting': { level: 'must', title: 'It has a `name` setting' },
  'github-releases': { level: 'must', title: 'It has releases on GitHub' },
  'github-version': { level: 'must', title: 'GitHub has the version that is on npm, or a newer one' },
  // Skipped when the file could not be read. Then `github-version` says why
  'github-name': { level: 'must', title: 'GitHub has the code of this plugin, and not of another one', maySkip: true },
  'not-a-beta': { level: 'must', title: 'Its normal version on npm is not a beta' },
  'npm-dependencies': { level: 'must', title: 'The packages it uses come from npm' },
  'clean-shutdown': { level: 'must', title: 'It stops in time when Homebridge stops', maySkip: true },
  'fork-alias': { level: 'must', title: 'A fork has another `pluginAlias` than the original', maySkip: true },

  'no-secret-files': { level: 'person', title: 'It does not read private keys, SSH files or other secrets' },
  'no-env-files': { level: 'person', title: 'It does not read `.env` files' },
  'no-dynamic-code': { level: 'person', title: 'It does not run text as code, such as with `eval()`' },
  'no-dynamic-require': { level: 'person', title: 'It does not choose which code to load while it runs' },
  'no-unsafe-commands': { level: 'person', title: 'It does not build commands from outside input' },
  'readable-code': { level: 'person', title: 'All of its code can be read' },
  'free-to-use': { level: 'person', title: 'All of its functions are free' },
  'no-script-privileges': { level: 'person', title: 'Its scripts do not ask for more rights' },
  'runs-here': { level: 'person', title: 'It can run on the computer that does these checks' },
  'writes-in-storage': { level: 'person', title: 'It only writes files in the Homebridge storage folder' },
  'fork-differs': { level: 'person', title: 'A fork is not almost the same as the original' },

  'not-deprecated': { level: 'warning', title: 'It is not deprecated on npm' },
  'recent-version': { level: 'warning', title: 'It had a new version in the last year' },
  'not-archived': { level: 'warning', title: 'Its GitHub repository is not archived' },
  'no-critical-vulnerabilities': { level: 'warning', title: 'Its dependencies have no critical security problems' },
  'no-high-vulnerabilities': { level: 'warning', title: 'Its dependencies have no serious security problems' },
}

/**
 * - `passed`: every `must` check is fine, and nothing waits for a person
 * - `failed`: a `must` check found a problem
 * - `needs-person`: nothing is known to be wrong, but someone has to look
 * - `unfinished`: a `must` check did not work, so there is no answer. The author has nothing to fix
 */
export type LevelsResult = 'passed' | 'failed' | 'needs-person' | 'unfinished'

export interface LevelsReport {
  result: LevelsResult
  mustFix: Finding[]
  needsPerson: Finding[]
  warnings: Finding[]
  skipped: Finding[]
  unfinished: Array<{ check: CheckId, message: string }>
  passed: CheckId[]
}

const OUTCOMES: readonly unknown[] = ['pass', 'problem', 'skipped', 'error'] satisfies Outcome[]

/** The plugin's code ran next to the script that wrote these, so only take what has the right shape. */
export function parseFindings(value: unknown): Finding[] | null {
  const isText = (text: unknown): text is string => typeof text === 'string'
  const valid = Array.isArray(value) && value.every(finding =>
    isText(finding?.check)
    && Object.hasOwn(CHECKS, finding.check)
    && OUTCOMES.includes(finding.outcome)
    && isText(finding.message)
    && (finding.where === undefined || (Array.isArray(finding.where) && finding.where.every(isText))))
  return valid ? value : null
}

// The only checks that need the plugin to run
const RUN_CHECKS: ReadonlySet<CheckId> = new Set<CheckId>([
  'runs-here',
  'installs',
  'loads',
  'alias-matches-code',
  'starts-without-settings',
  'starts-with-settings',
  'survives-network-failure',
  'survives-wrong-settings',
  'no-secrets-in-log',
  'writes-in-storage',
  'clean-shutdown',
  'frees-port',
])

/**
 * What to take from the container that ran the plugin. It can add a problem to any check, but it cannot say that the
 * files of the plugin are fine, as only the container that read them knows that.
 */
export function fromRunning(findings: Finding[]): Finding[] {
  return findings.filter(x => x.outcome === 'problem' || RUN_CHECKS.has(x.check))
}

/** A finding that a person looked at and accepted, from `accepted-findings.json`. */
export interface Accepted {
  check: string
  where: string[]
}

/**
 * Leaves out the findings that a person accepted in an earlier version. When the same thing is now also in another
 * file, a person has to look again.
 */
export function acceptFindings(findings: Finding[], accepted: Accepted[]): Finding[] {
  return findings.map((finding) => {
    const { check, outcome, where = [] } = finding
    const decision = CHECKS[check].level === 'person' && outcome === 'problem'
      ? accepted.find(x => x.check === check)
      : undefined
    return decision && where.every(x => decision.where.includes(x))
      ? {
          check,
          // It still cannot run, so the checks that need that have no answer
          outcome: check === 'runs-here'
            ? 'skipped'
            : 'pass',
          message: `${CHECKS[check].title}: a person accepted this`,
        }
      : finding
  })
}

export function sortIntoLevels(findings: Finding[]): LevelsReport {
  const checks = Object.entries(CHECKS) as Array<[CheckId, Check]>
  const of = (check: CheckId, outcome: Outcome) => findings.filter(x => x.check === check && x.outcome === outcome)
  const problems = (level: Level) => checks.filter(([, x]) => x.level === level).flatMap(([id]) => of(id, 'problem'))

  const mustFix = problems('must')
  const needsPerson = problems('person')
  const cannotRun = findings.some(x => x.check === 'runs-here' && (x.outcome === 'problem' || x.outcome === 'skipped'))

  // A check that said nothing also has no answer, such as when the run stopped early. It must never look like a pass
  const unfinished = checks.flatMap(([check, { level, maySkip }]) => {
    if ((level !== 'must' && level !== 'person') || of(check, 'problem').length) {
      return []
    }
    // A person looks at it instead, or already did
    if (cannotRun && RUN_CHECKS.has(check)) {
      return []
    }
    const [failed] = of(check, 'error')
    if (failed) {
      return [
        { check, message: failed.message },
      ]
    }
    const [skipped] = of(check, 'skipped')
    const answered = of(check, 'pass').length > 0 || (skipped && (maySkip || level === 'person'))
    return answered
      ? []
      : [
          { check, message: skipped?.message ?? 'This was not checked' },
        ]
  })

  return {
    result: mustFix.length
      ? 'failed'
      : unfinished.length
        ? 'unfinished'
        : needsPerson.length
          ? 'needs-person'
          : 'passed',
    mustFix,
    needsPerson,
    warnings: problems('warning'),
    skipped: checks.flatMap(([id]) => of(id, 'skipped')).filter(x => !unfinished.some(y => y.check === x.check)),
    unfinished,
    passed: checks
      .map(([id]) => id)
      .filter(id => of(id, 'pass').length && !of(id, 'problem').length && !of(id, 'error').length),
  }
}

const HEADINGS: Record<LevelsResult, string> = {
  'passed': '🟢 Checks passed',
  'failed': '🔴 Problem found',
  'needs-person': '🔍 Waiting for the Homebridge team',
  'unfinished': '⚪ The checks did not finish',
}

/** The report in Markdown. `describe` can replace the message of a finding with a longer explanation. */
export function formatLevels(
  report: LevelsReport,
  version: string,
  describe: (finding: Finding) => string = finding => `- ${finding.message}`,
): string {
  const parts = [
    `### ${HEADINGS[report.result]}\n\n${version
      ? `Checked version: \`${version}\``
      : 'The version could not be read.'}`,
  ]
  const add = (title: string, lines: string[]) => {
    if (lines.length) {
      parts.push(`**${title}**\n\n${lines.join('\n')}`)
    }
  }

  add('Must be fixed', report.mustFix.map(describe))
  add(report.result === 'failed'
    ? 'A person from the team will look at this later, when the points above are fixed'
    : 'A person from the team will look at this', report.needsPerson.map(describe))
  add('Could not be checked. This is not a problem with the plugin', report.result === 'failed'
    ? []
    : report.unfinished.map(x => `- ${CHECKS[x.check].title}: ${x.message}`))
  add('Warnings that users will see', report.warnings.map(describe))
  add('Did not apply', report.skipped.map(x => `- ${CHECKS[x.check].title}: ${x.message}`))
  if (report.passed.length) {
    parts.push(`<details>\n<summary>Checks that are fine: ${report.passed.length}</summary>\n\n${report.passed.map(x => `- ${CHECKS[x].title}`).join('\n')}\n\n</details>`)
  }
  return parts.join('\n\n')
}
