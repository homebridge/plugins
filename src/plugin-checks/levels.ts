import type { CheckId, Finding, Outcome } from './workspace/findings.js'

/**
 * Who has to do something when a check finds a problem. A plugin is only certified when every check is fine:
 * - `must`: the author has to fix it
 * - `person`: this is not always wrong, so someone on the team looks at it first
 * - `note`: a limit of our test, and not a problem with the plugin. It never stops a plugin
 * - `hint`: a question for the author about something in the code, and it can be wrong. It never stops a plugin. We
 *   also look at it when we read the code
 * - `tip`: something good that we do not ask for. It never stops a plugin
 */
export type Level = 'must' | 'person' | 'note' | 'hint' | 'tip'

/** Only these can stop a plugin. */
const isRule = (level: Level) => level === 'must' || level === 'person'

interface Check {
  level: Level
  title: string
  // An example or a tip, for `CHECKS.md`
  more?: string
  // The answer can change without a new version of the plugin, so it is asked again every week
  anytime?: true
  // A check that does not apply to every plugin, for `must`. When any other one was skipped, the checks did not finish
  maySkip?: true
  // Without it, other checks have no answer either. So a plugin cannot get a pass for it
  noPass?: true
  // It asks npm or GitHub about the published plugin, so there is no answer for a local package
  publishedOnly?: true
}

/**
 * Did you add a `must` or `person` check, or make one stricter? Then raise the number in `checks-number.json` by one, and
 * change its list. Only then are the plugins that were already checked tested again, and the new result counts at once.
 * Try the new check on all plugins first. Also add a line to the wiki page `Certified-Program-Updates`, for developers.
 */
export const CHECKS: Record<CheckId, Check> = {
  'installs': {
    level: 'must',
    title: 'It installs',
    more: 'npm can install it, on a computer with a normal Homebridge.',
    noPass: true,
  },
  'keyword': { level: 'must', title: 'It has the `homebridge-plugin` keyword, which Homebridge needs to load it', more: 'In `keywords` of `package.json`.' },
  'no-install-scripts': { level: 'must', title: 'It runs no script when it is installed', more: 'No `preinstall`, `install` or `postinstall` in `package.json`.' },
  'homebridge-version': { level: 'must', title: 'It supports the current Homebridge version', more: '`engines.homebridge` includes the current stable version.' },
  'loads': { level: 'must', title: 'Homebridge can load its code', noPass: true },
  'no-bundled-homebridge': { level: 'must', title: 'It does not bring its own copy of Homebridge', more: '`homebridge` and `hap-nodejs` are not in `dependencies`. Put `homebridge` in `devDependencies`.' },
  'schema-exists': {
    level: 'must',
    title: 'It has a settings screen',
    more: 'A [`config.schema.json`](https://developers.homebridge.io/#/config-screen/schema), or its own custom one.',
    noPass: true,
  },
  'schema-valid': { level: 'must', title: 'The settings screen is valid' },
  'plugin-alias': { level: 'must', title: 'The settings screen has a `pluginAlias`', noPass: true },
  'alias-matches-code': { level: 'must', title: 'The `pluginAlias` matches the code', maySkip: true },
  'platform-plugin': {
    level: 'must',
    title: 'It is a platform plugin',
    more: 'See [platform plugins](https://developers.homebridge.io/#/api/platform-plugins).',
    noPass: true,
  },
  'starts-without-settings': { level: 'must', title: 'Homebridge starts when the plugin has no settings', more: 'A missing or empty setting must not stop Homebridge.' },
  'starts-with-settings': { level: 'must', title: 'Homebridge starts when the plugin has settings' },
  'survives-network-failure': {
    level: 'must',
    title: 'It does not crash without a network or internet',
    more: 'Such as after a power cut, when the router is still starting.',
    maySkip: true,
  },
  'survives-wrong-settings': {
    level: 'must',
    title: 'It does not crash when a setting is wrong',
    more: 'Such as an address with a typing mistake, or a port that is too high. We try these one at a time, and only when the limits in `config.schema.json` allow them. The plugin can write an error to the log, and do nothing more.',
    maySkip: true,
  },
  'no-secrets-in-log': {
    level: 'must',
    title: 'It does not write passwords or keys to the log',
    more: 'Also not with debug on, and not as a part of an address, such as `mqtt://user:password@192.168.1.10`.',
    maySkip: true,
  },
  'frees-port': { level: 'must', title: 'It does not keep a port in use after a restart', maySkip: true },
  'source-public': {
    level: 'must',
    publishedOnly: true,
    title: 'Its source code is public on GitHub',
    noPass: true,
  },
  // Skipped when the file could not be read. Then `github-version` says why
  'github-name': {
    level: 'must',
    publishedOnly: true,
    title: 'GitHub has the code of this plugin, and not of another one',
    more: 'The `package.json` on GitHub has the same `name` as on npm. Is the plugin in a folder of the repository? Then set `repository.directory` to that folder.',
    maySkip: true,
  },
  'not-a-beta': {
    level: 'must',
    publishedOnly: true,
    title: 'Its normal version on npm is not a beta',
    more: 'Such as `2.0.0-beta.1`. Publish a beta with `npm publish --tag beta`.',
  },
  'npm-dependencies': { level: 'must', title: 'The packages it uses come from npm', more: 'Not from a link to a website or a git repository.' },
  'fork-alias': {
    level: 'must',
    publishedOnly: true,
    title: 'A fork has another `pluginAlias` than the original',
    maySkip: true,
  },

  'no-secret-files': { level: 'person', title: 'It does not read private keys, SSH files or other secrets', more: 'Such as password files.' },
  'no-env-files': { level: 'person', title: 'It does not read `.env` files' },
  'no-dynamic-code': { level: 'person', title: 'It does not run text as code, such as with `eval()`' },
  'no-dynamic-require': { level: 'person', title: 'It does not choose which code to load while it runs', more: 'Such as with `require(name)`.' },
  'no-unsafe-commands': { level: 'person', title: 'It does not build commands from outside input' },
  'readable-code': { level: 'person', title: 'All of its code can be read', more: 'It has no ready-made program, and its code is not scrambled.' },
  'free-to-use': { level: 'person', title: 'All of its functions are free', more: 'It has no licence key, trial or paid version. See [Free to use](https://developers.homebridge.io/#/certification/get-certified#free-to-use).' },
  'no-script-privileges': { level: 'person', title: 'Its scripts do not ask for more rights', more: 'Such as with `sudo`.' },
  'writes-in-storage': { level: 'person', title: 'It only writes files in the Homebridge storage folder' },
  'no-made-up-state': {
    level: 'person',
    title: 'A sensor, lock or garage door does not say that all is safe when the plugin does not know',
    more: 'Such as "no smoke" or "locked" without internet. An error is better: the Home app then shows "No Response".',
  },
  'fork-differs': { level: 'person', publishedOnly: true, title: 'A fork is not almost the same as the original' },

  // Small things, which are just as needed
  'licence': { level: 'must', title: 'It has a licence' },
  'node-versions': {
    level: 'must',
    title: 'It supports Node 22, 24 and 26',
    more: 'All [supported LTS versions](https://github.com/homebridge/homebridge/wiki/How-To-Update-Node.js), in `engines.node`.',
  },
  'schema-required-list': {
    level: 'must',
    title: '`required` is a list in the settings screen',
    more: 'On the parent object, and not `"required": true` on a single field.',
  },
  'issues-enabled': { level: 'must', publishedOnly: true, title: 'Users can report issues on GitHub' },
  'security-reporting': {
    level: 'must',
    publishedOnly: true,
    anytime: true,
    title: 'People can report a security problem in private on GitHub',
    more: 'In the settings of your repository, go to "Advanced Security" and enable "Private vulnerability reporting". It needs no new version.',
    // GitHub has no answer for an archived repository, and another check finds that
    maySkip: true,
  },
  'homepage': {
    level: 'must',
    title: 'It has a `homepage`',
    more: 'In `package.json`. It starts with `https://`.',
  },
  'bugs-url': {
    level: 'must',
    title: 'It has a `bugs.url`',
    more: 'In `package.json`. It starts with `https://`.',
  },
  'extra-keywords': {
    level: 'must',
    title: 'It has more keywords, so users can find it',
    more: 'Next to `homebridge-plugin`, such as the brand.',
  },
  'transport-keywords': {
    level: 'must',
    title: 'It has the `supports-hap` or `supports-matter` keyword',
    more: 'See [supported transports](https://github.com/homebridge/plugins#declaring-supported-transports).',
  },
  'name-setting': { level: 'must', title: 'It has a `name` setting' },
  'github-releases': { level: 'must', publishedOnly: true, title: 'It has releases on GitHub' },
  'github-version': {
    level: 'must',
    publishedOnly: true,
    title: 'GitHub has the version that is on npm, or a newer one',
    more: 'A newer one is fine, such as a beta that you are preparing.',
  },
  'clean-shutdown': {
    level: 'must',
    title: 'It stops in time when Homebridge stops',
    more: 'Within 12 seconds.',
    maySkip: true,
  },

  'not-deprecated': {
    level: 'must',
    publishedOnly: true,
    anytime: true,
    title: 'It is not deprecated on npm',
  },
  'recent-version': {
    level: 'must',
    publishedOnly: true,
    anytime: true,
    title: 'It had a new version in the last year',
    more: 'A beta also counts.',
  },
  'not-archived': {
    level: 'must',
    publishedOnly: true,
    anytime: true,
    title: 'Its GitHub repository is not archived',
  },
  'no-critical-vulnerabilities': { level: 'must', anytime: true, title: 'Its dependencies have no critical security problems' },
  'no-high-vulnerabilities': { level: 'must', anytime: true, title: 'Its dependencies have no serious security problems' },

  'runs-here': {
    level: 'note',
    title: 'It can run on the computer that does these checks',
    more: 'Some plugins need Bluetooth or macOS, for example.',
    noPass: true,
  },

  'stable-accessory-id': {
    level: 'hint',
    title: 'The ID of an accessory is not made from a name or an address',
    more: 'When a user changes that name or address, the Home app gets a new accessory, and the old one is gone with its room and automations. See [common mistakes](https://developers.homebridge.io/#/certification/common-mistakes#a-small-change-in-the-settings-makes-a-new-accessory).',
    noPass: true,
  },

  'npm-provenance': {
    level: 'tip',
    publishedOnly: true,
    title: 'npm shows that the package was built from its public code',
    more: 'This is called provenance. Then users know that nobody changed the package on the way to npm. You get it when a GitHub workflow publishes your plugin with [trusted publishing](https://docs.npmjs.com/trusted-publishers), and that also needs no npm token.',
    noPass: true,
  },
}

/**
 * - `passed`: every check is fine, and nothing waits for a person
 * - `failed`: a `must` check found a problem
 * - `needs-person`: nothing is known to be wrong, but someone has to look
 * - `unfinished`: a check that needs an answer did not work. The author has nothing to fix
 */
export type LevelsResult = 'passed' | 'failed' | 'needs-person' | 'unfinished'

export interface LevelsReport {
  result: LevelsResult
  mustFix: Finding[]
  needsPerson: Finding[]
  // What our computer could not test. This never stops a plugin
  notes: Finding[]
  // Questions for the author. These can be wrong, and never stop a plugin
  hints: Finding[]
  // Good things that the author can do. These never stop a plugin
  tips: Finding[]
  skipped: Finding[]
  unfinished: Array<{ check: CheckId, message: string }>
  // Without an answer, whatever the reason. The list that users see must not show these as fine
  noAnswer: CheckId[]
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
  'no-made-up-state',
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

/** What a person accepted for a plugin, from `accepted-findings.json`. */
export interface Accepted {
  check: string
  // A finding that a person looked at, in these files
  where?: string[]
  // A pass: the team does not ask this of the plugin, wherever it is found. Everyone can read why
  reason?: string
}

/** The passes that this version needs. */
export function findPasses(findings: Finding[], accepted: Accepted[]): Accepted[] {
  return accepted.filter(({ check, reason }) => reason
    && Object.hasOwn(CHECKS, check)
    && !CHECKS[check as CheckId].noPass
    && findings.some(x => x.check === check && x.outcome === 'problem'))
}

/**
 * Leaves out the findings that a person accepted in an earlier version. When the same thing is now also in another
 * file, a person has to look again. A pass is for the whole check.
 */
export function acceptFindings(findings: Finding[], accepted: Accepted[]): Finding[] {
  const passes = new Set(findPasses(findings, accepted).map(x => x.check))
  return findings.map((finding) => {
    const { check, outcome, where = [] } = finding
    const decision = CHECKS[check].level === 'person' && outcome === 'problem'
      ? accepted.find(x => x.check === check && x.where)
      : undefined
    return (passes.has(check) && outcome === 'problem') || (decision && where.every(x => decision.where?.includes(x)))
      ? {
          check,
          outcome: 'pass',
          message: `${CHECKS[check].title}: a person accepted this`,
        }
      : finding
  })
}

export function sortIntoLevels(findings: Finding[], local = false): LevelsReport {
  const checks = (Object.entries(CHECKS) as Array<[CheckId, Check]>)
    .filter(([id, { publishedOnly }]) => !local || !publishedOnly || findings.some(x => x.check === id))
  const of = (check: CheckId, outcome: Outcome) => findings.filter(x => x.check === check && x.outcome === outcome)
  const problems = (level: Level) => checks.filter(([, x]) => x.level === level).flatMap(([id]) => of(id, 'problem'))

  const mustFix = problems('must')
  const needsPerson = problems('person')
  const cannotRun = of('runs-here', 'problem').length > 0

  // A check that said nothing also has no answer, such as when the run stopped early. It must never look like a pass
  const unfinished = checks.flatMap(([check, { level, maySkip }]) => {
    if (!isRule(level) || of(check, 'problem').length) {
      return []
    }
    // A person looks at it instead, when they read the code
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

  const isFine = (check: CheckId) => of(check, 'pass').length > 0 && !of(check, 'problem').length && !of(check, 'error').length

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
    notes: problems('note'),
    hints: problems('hint'),
    tips: problems('tip'),
    skipped: checks.flatMap(([id]) => of(id, 'skipped')).filter(x => !unfinished.some(y => y.check === x.check)),
    unfinished,
    noAnswer: checks
      .filter(([id, { level, maySkip }]) => {
        const mayNotApply = maySkip || level !== 'must'
        const applies = !(mayNotApply && of(id, 'skipped').length) || (cannotRun && RUN_CHECKS.has(id))
        return isRule(level) && applies && !of(id, 'problem').length && !isFine(id)
      })
      .map(([id]) => id),
    // Without a hint, there can still be something that the script did not see
    passed: checks.filter(([id, { level }]) => level !== 'hint' && isFine(id)).map(([id]) => id),
  }
}

const SHIELDS = 'https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields'
/** The shields of the Homebridge UI, for what is fine and for what is not. The text next to one always says the same. */
export const FINE = `<img src="${SHIELDS}/certified.svg" width="18" height="18" align="top" alt="">`
export const OPEN = `<img src="${SHIELDS}/applied.svg" width="18" height="18" align="top" alt="">`

const HEADINGS: Record<LevelsResult, string> = {
  'passed': 'Checks passed',
  'failed': 'Some points need a change',
  'needs-person': 'Waiting for the Homebridge team',
  'unfinished': 'The checks did not finish',
}

const LOCAL = '**This only tests the package from `npm pack`. It does not check your GitHub repository or your versions on npm, and it does not certify the plugin.**'

/** The report when nothing was checked, such as with a wrong file or without Docker. Then only the reason helps. */
export function formatErrors(errors: string[], local = false): string {
  return [
    ...(local
      ? [LOCAL]
      : []),
    `### ${HEADINGS.unfinished}\n\nNothing was checked. This is the reason:`,
    ...errors,
  ].join('\n\n')
}

/** The report in Markdown. `describe` can replace the message of a finding with a longer explanation. */
export function formatLevels(
  report: LevelsReport,
  version: string,
  describe: (finding: Finding) => string = finding => `- ${finding.message}`,
  passes: Accepted[] = [],
  local = false,
): string {
  const heading = local && report.result === 'needs-person'
    ? 'Points to review'
    : HEADINGS[report.result]
  const parts = [
    ...(local
      ? [LOCAL]
      : []),
    `### ${heading}\n\n${version
      ? `Checked version: \`${version}\``
      : 'The version could not be read.'}`,
  ]
  const add = (title: string, lines: string[], shield?: string) => {
    if (lines.length) {
      parts.push(`${shield
        ? `${shield} `
        : ''}**${title}**\n\n${lines.join('\n')}`)
    }
  }

  add('Must be fixed', report.mustFix.map(describe), OPEN)
  add(local
    ? 'Points to review before submitting'
    : report.result === 'failed'
      ? 'A person from the team will look at this later, when the points above are fixed'
      : 'A person from the team will look at this', report.needsPerson.map(describe), OPEN)
  add('Could not be checked. This is not a problem with the plugin', report.result === 'failed'
    ? []
    : report.unfinished.map(x => `- ${CHECKS[x.check].title}: ${x.message}`))
  add('Could not be tested on our computer. This is not a problem with the plugin', report.notes.map(describe))
  add(`A question about the code. This does not count as a problem, and the script can be wrong${local
    ? ''
    : '. We also look at it when we read the code'}`, report.hints.map(describe))
  add('A tip. You do not have to do this', report.tips.map(describe))
  add('Not asked of this plugin. The Homebridge team decided this', passes.map(x => `- ${CHECKS[x.check as CheckId].title}: ${x.reason}`))
  const fine = report.passed.filter(x => !passes.some(y => y.check === x))
  if (fine.length) {
    parts.push(`<details>\n<summary>${FINE} Checks that are fine: ${fine.length}</summary>\n\n${fine.map(x => `- ${CHECKS[x].title}`).join('\n')}\n\n</details>`)
  }
  return parts.join('\n\n')
}
