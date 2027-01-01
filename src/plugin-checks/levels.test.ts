import type { CheckId, Finding, Outcome } from './workspace/findings.js'

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { acceptFindings, CHECKS, findPasses, formatErrors, formatLevels, fromRunning, OPEN, parseFindings, sortIntoLevels } from './levels.js'

const ids = Object.keys(CHECKS) as CheckId[]

function finding(check: CheckId, outcome: Outcome, message = `${check} message`): Finding {
  return { check, outcome, message }
}

/** The findings of a plugin with nothing wrong, with some of them replaced or (with null) left out */
function findings(changes: Partial<Record<CheckId, Outcome | null>> = {}): Finding[] {
  return ids
    .filter(id => changes[id] !== null)
    .map(id => finding(id, changes[id] ?? 'pass'))
}

describe('local previews', () => {
  it('leaves out publication checks without counting them as passes or hiding missing runtime checks', () => {
    const local = findings({ 'recent-version': null, 'github-version': null, 'fork-alias': null })
    expect(sortIntoLevels(local).result).toBe('unfinished')
    const report = sortIntoLevels(local, true)
    expect(report.result).toBe('passed')
    expect(report.passed).not.toContain('github-version')
    expect(sortIntoLevels(local.filter(x => x.check !== 'installs'), true).result).toBe('unfinished')
    expect(sortIntoLevels([
      ...local,
      finding('source-public', 'problem'),
    ], true).result).toBe('failed')
  })

  it('does not promise a Homebridge review of a local archive', () => {
    const report = sortIntoLevels(findings({ 'no-secret-files': 'problem' }), true)
    expect(report.result).toBe('needs-person')
    const text = formatLevels(report, '1.0.0', undefined, [], true)
    expect(text).toContain('no-secret-files message')
    expect(text).not.toContain('Homebridge team')
    expect(text).not.toContain('A person from the team')
  })

  it('says first that it does not certify the plugin, also when nothing was checked', () => {
    const first = /^\*\*This only tests the package .+ it does not certify the plugin\.\*\*\n\n### /
    expect(formatLevels(sortIntoLevels(findings(), true), '1.0.0', undefined, [], true)).toMatch(first)
    expect(formatErrors(['The file is wrong'], true)).toMatch(first)
    expect(formatLevels(sortIntoLevels(findings()), '1.0.0')).toMatch(/^### /)
  })
})

describe('the list of checks', () => {
  it('has a level for every check that is made, and no others', () => {
    const made = ['workspace/index.ts', 'github-repo.ts', 'fork.ts']
      .map(file => readFileSync(join(import.meta.dirname, file), 'utf8'))
      .join('\n')

    // A check in this list that nothing reports would stop every plugin, as it never has an answer
    expect(ids.filter(id => !made.includes(`'${id}'`))).toEqual([])
    const reported = [
      ...made.matchAll(/\b(?:pass|fail|review|note|couldNotCheck)\(\s*'([\w-]+)'/g),
    ].map(x => x[1])
    expect(reported.length).toBeGreaterThan(50)
    expect(reported.filter(id => !Object.hasOwn(CHECKS, id))).toEqual([])
  })

  it('has the mark `publishedOnly` on every check that a local package does not get, and on no others', () => {
    const readCode = (file: string) => readFileSync(join(import.meta.dirname, file), 'utf8')
    // From the first npm check to the method after the last one. `index.ts` never uses the other two files for a local package
    const npm = readCode('workspace/index.ts').match(/ private checkAge\([\s\S]+? private async testNpmPackage\([\s\S]+?\n {2}\}\n/)?.[0]
    const skipped = [
      npm,
      readCode('github-repo.ts'),
      readCode('fork.ts'),
    ].join('\n')
    // Without the mark, each local package gets "The checks did not finish"
    expect(ids.filter(id => CHECKS[id].publishedOnly)).toEqual(ids.filter(id => skipped.includes(`'${id}'`)))
  })

  it('has a new number when a check was added', () => {
    const { checks, person, anytime } = JSON.parse(readFileSync(join(import.meta.dirname, 'checks-number.json'), 'utf8'))
    const now = ids.filter(id => ['must', 'person'].includes(CHECKS[id].level)).toSorted()
    // Does this fail? Change the list, and raise the number by one. Else older results stay as they are
    expect(checks).toEqual(now)
    // The scripts cannot read the list above
    expect(person).toEqual(ids.filter(id => CHECKS[id].level === 'person').toSorted())
    expect(anytime).toEqual(ids.filter(id => CHECKS[id].anytime).toSorted())
  })

  it('has each check in one line of the list that users see', () => {
    const list = JSON.parse(readFileSync(join(import.meta.dirname, 'check-list.json'), 'utf8')) as Array<{ checks: string[] }>
    expect(list.flatMap(x => x.checks).toSorted()).toEqual([
      ...ids.filter(id => ['must', 'person'].includes(CHECKS[id].level)),
      'code-review',
    ].toSorted())
  })
})

describe('checks without an answer', () => {
  it('says which ones, so that nobody sees them as fine', () => {
    const noAnswer = (changes: Parameters<typeof findings>[0]) => sortIntoLevels(findings(changes)).noAnswer
    expect(noAnswer({})).toEqual([])
    // These do not apply to every plugin
    expect(noAnswer({ 'fork-alias': 'skipped', 'fork-differs': 'skipped' })).toEqual([])
    expect(noAnswer({ 'loads': 'problem', 'starts-with-settings': null, 'survives-wrong-settings': 'error' }))
      .toEqual(['starts-with-settings', 'survives-wrong-settings'])
    // It cannot run there, so a check that was skipped says nothing about the plugin
    expect(noAnswer({ 'runs-here': 'problem', 'survives-network-failure': 'skipped' })).toEqual(['survives-network-failure'])
  })
})

describe('acceptFindings', () => {
  const problem = (where?: string[], check: CheckId = 'no-secret-files'): Finding => ({
    ...finding(check, 'problem'),
    ...(where && { where }),
  })
  const accepted = [
    {
      check: 'no-secret-files',
      where: ['a.js', 'b.js'],
    },
    { check: 'loads', where: [] },
  ]

  it('leaves out what a person accepted in the same files', () => {
    expect(acceptFindings([
      problem(['b.js']),
    ], accepted)[0]?.outcome).toBe('pass')
  })

  it('asks a person again when it is also in another file', () => {
    expect(acceptFindings([
      problem(['a.js', 'c.js']),
    ], accepted)[0]?.outcome).toBe('problem')
    expect(acceptFindings([
      problem(['a.js']),
    ], [])[0]?.outcome).toBe('problem')
  })

  it('never accepts something that must be fixed', () => {
    expect(acceptFindings([
      problem(undefined, 'loads'),
    ], accepted)[0]?.outcome).toBe('problem')
  })

  const pass = (check: CheckId) => [
    { check, reason: 'It is not a secret.' },
  ]

  it.each([
    'no-secrets-in-log',
    'no-secret-files',
    'licence',
    'recent-version',
  ] as const)('lets a plugin with a pass for %s through, and says why', (check) => {
    const all = [
      ...findings({ [check]: null }),
      problem(['any.js'], check),
      problem(['other.js'], check),
    ]
    const report = sortIntoLevels(acceptFindings(all, pass(check)))

    expect(report.result).toBe('passed')
    // Only once, as it is not in the list of what is fine
    expect(formatLevels(report, '1.0.0', undefined, findPasses(all, pass(check))).split(CHECKS[check].title).slice(1))
      .toEqual([
        expect.stringContaining(': It is not a secret.'),
      ])
  })

  it('still fails on any other rule', () => {
    const all = findings({ 'no-secrets-in-log': 'problem', 'npm-dependencies': 'problem' })
    expect(sortIntoLevels(acceptFindings(all, pass('no-secrets-in-log'))).mustFix.map(x => x.check)).toEqual(['npm-dependencies'])
  })

  it('does not talk about a pass that this version does not need', () => {
    expect(findPasses(findings(), pass('no-secrets-in-log'))).toEqual([])
    expect(formatLevels(sortIntoLevels(findings()), '1.0.0')).not.toContain('Not asked')
  })

  it.each(['installs', 'loads'] as const)('has no pass for %s', (check) => {
    expect(acceptFindings([
      problem(undefined, check),
    ], pass(check))[0]?.outcome).toBe('problem')
  })

  it('has every rule that can have a pass in the menu of the workflow', () => {
    const workflow = readFileSync(join(import.meta.dirname, '../../.github/workflows/plugin-decision.yml'), 'utf8')
    const menu = workflow.split('- none\n')[1]?.split(/\n\s*\n/)[0]?.split('\n').map(x => x.replace(/^\s*- /, ''))
    expect(menu).toEqual(ids.filter(id => !CHECKS[id].noPass).toSorted())
  })
})

describe('sortIntoLevels', () => {
  it('passes a plugin with nothing wrong', () => {
    const report = sortIntoLevels(findings())

    expect(report.result).toBe('passed')
    expect(report.passed).toEqual(ids.filter(id => CHECKS[id].level !== 'hint'))
  })

  it.each(ids.filter(id => CHECKS[id].level === 'must'))('fails on a problem with %s', (id) => {
    const report = sortIntoLevels(findings({ [id]: 'problem' }))

    expect(report.result).toBe('failed')
    expect(report.mustFix.map(x => x.check)).toEqual([id])
  })

  it.each(ids.filter(id => CHECKS[id].level === 'person'))('waits for a person on a problem with %s', (id) => {
    const report = sortIntoLevels(findings({ [id]: 'problem' }))

    expect(report.result).toBe('needs-person')
    expect(report.needsPerson.map(x => x.check)).toEqual([id])
  })

  it.each(['error', null, 'skipped'] as const)('has no answer when a check that must pass did not work (%s)', (outcome) => {
    const report = sortIntoLevels(findings({ installs: outcome }))

    expect(report.result).toBe('unfinished')
    expect(report.unfinished.map(x => x.check)).toEqual(['installs'])
  })

  it('has no answer when the code could not be read, as a person may have to look at it', () => {
    expect(sortIntoLevels(findings({ 'no-secret-files': 'error' })).result).toBe('unfinished')
  })

  it('has no answer when npm could not say if there are security problems', () => {
    expect(sortIntoLevels(findings({ 'no-high-vulnerabilities': 'error' })).result).toBe('unfinished')
  })

  it('passes when a check does not apply to the plugin, and says so', () => {
    const report = sortIntoLevels(findings({ 'survives-network-failure': 'skipped' }))

    expect(report.result).toBe('passed')
    expect(report.skipped.map(x => x.check)).toEqual(['survives-network-failure'])
    // The author has nothing to do for it
    expect(formatLevels(report, '1.0.0')).not.toContain('survives-network-failure message')
  })

  it('does not stop a plugin that cannot run here, and says so', () => {
    const read = findings().filter(x => fromRunning([x]).length === 0)
    const cannotRun = [
      ...read,
      {
        ...finding('runs-here', 'problem'),
        where: ['bluetooth'],
      },
    ]
    const report = sortIntoLevels(cannotRun)

    expect(report.result).toBe('passed')
    expect(report.unfinished).toEqual([])
    expect(report.passed).not.toContain('loads')
    expect(report.noAnswer).toContain('loads')
    expect(formatLevels(report, '1.2.3')).toContain('**Could not be tested on our computer. This is not a problem with the plugin**\n\n- runs-here message')
    // Other problems still count
    expect(sortIntoLevels([
      ...cannotRun,
      finding('schema-valid', 'problem'),
    ]).result).toBe('failed')
  })

  it.each(ids.filter(id => CHECKS[id].level === 'hint'))('only asks a question for %s, and changes nothing else', (id) => {
    const report = sortIntoLevels(findings({ [id]: 'problem' }))

    expect({ ...report, hints: [] }).toEqual(sortIntoLevels(findings()))
    expect(report.hints.map(x => x.check)).toEqual([id])
    const text = formatLevels(report, '1.0.0')
    expect(text).toMatch(/^### Checks passed/)
    expect(text).toContain(`the script can be wrong. We also look at it when we read the code**\n\n- ${id} message`)
    expect(formatLevels(sortIntoLevels(findings({ [id]: 'problem' }), true), '1.0.0', undefined, [], true)).toContain(`the script can be wrong**\n\n- ${id} message`)
    // It also stops nothing when it did not work, and it is never in the list of what is fine
    for (const outcome of ['pass', 'error', 'skipped', null] as const) {
      const { result, unfinished, noAnswer, passed } = sortIntoLevels(findings({ [id]: outcome }))
      expect([
        result,
        unfinished,
        noAnswer,
        passed.includes(id),
      ]).toEqual(['passed', [], [], false])
    }
  })

  it.each(ids.filter(id => CHECKS[id].level === 'tip'))('only gives a tip for %s, and changes nothing else', (id) => {
    const fine = sortIntoLevels(findings())
    const report = sortIntoLevels(findings({ [id]: 'problem' }))

    expect(report).toEqual({
      ...fine,
      tips: [
        finding(id, 'problem'),
      ],
      passed: fine.passed.filter(x => x !== id),
    })
    const text = formatLevels(report, '1.0.0')
    expect(text).toMatch(/^### Checks passed/)
    expect(text).toContain(`**A tip. You do not have to do this**\n\n- ${id} message`)
    // It also stops nothing when it did not work
    for (const outcome of ['error', 'skipped', null] as const) {
      const { result, unfinished, noAnswer, tips } = sortIntoLevels(findings({ [id]: outcome }))
      expect([
        result,
        unfinished,
        noAnswer,
        tips,
      ]).toEqual(['passed', [], [], []])
    }
  })

  it('has no answer without any findings', () => {
    expect(sortIntoLevels([]).result).toBe('unfinished')
  })

  it('lets a known problem win over a check that did not work, and over a pass of the same check', () => {
    const report = sortIntoLevels([
      ...findings({ installs: 'error' }),
      finding('homebridge-version', 'problem'),
    ])

    expect(report.result).toBe('failed')
    expect(report.passed).not.toContain('homebridge-version')
  })
})

describe('formatLevels', () => {
  it('says what the author has to fix, and what a person looks at', () => {
    const text = formatLevels(sortIntoLevels(findings({
      'loads': 'problem',
      'licence': 'problem',
      'no-secret-files': 'problem',
      'not-archived': 'problem',
    })), '1.2.3')

    expect(text).toMatch(/^### Some points need a change\n\nChecked version: `1\.2\.3`/)
    expect(text).toContain(`${OPEN} **Must be fixed**\n\n- loads message\n- licence message\n- not-archived message`)
    expect(text).toContain('look at this later, when the points above are fixed**\n\n- no-secret-files message')
  })

  it('does not say that the plugin has a problem when a check did not work', () => {
    const text = formatLevels(sortIntoLevels(findings({ 'node-versions': 'error' })), '1.2.3')

    expect(text).toContain('### The checks did not finish')
    expect(text).toContain('It supports Node 22, 24 and 26: node-versions message')
    expect(text).not.toContain('Must be fixed')
  })

  it('only gives the reason when nothing was checked', () => {
    expect(formatErrors(['Failed to create container', 'It did not start']))
      .toBe('### The checks did not finish\n\nNothing was checked. This is the reason:\n\nFailed to create container\n\nIt did not start')
  })
})

describe('reading the findings the container reports', () => {
  it('accepts what the container writes', () => {
    const value = [
      {
        ...finding('no-env-files', 'problem'),
        where: ['a.js'],
      },
    ]

    expect(parseFindings(value)).toEqual(value)
  })

  it.each([
    [
      'something that is not a list',
      { check: 'installs' },
    ],
    [
      'a check that does not exist',
      [
        {
          ...finding('installs', 'pass'),
          check: 'looks-great',
        },
      ],
    ],
    [
      'a name every object has',
      [
        {
          ...finding('installs', 'pass'),
          check: 'toString',
        },
      ],
    ],
    [
      'an outcome that does not exist',
      [
        {
          ...finding('installs', 'pass'),
          outcome: 'perfect',
        },
      ],
    ],
    [
      'a message that is not text',
      [
        {
          ...finding('installs', 'pass'),
          message: {},
        },
      ],
    ],
    [
      'paths that are not text',
      [
        {
          ...finding('installs', 'pass'),
          where: [1],
        },
      ],
    ],
    [
      'an empty entry',
      [null],
    ],
  ])('refuses %s', (_name, value) => {
    expect(parseFindings(value)).toBeNull()
  })
})

describe('fromRunning', () => {
  it('takes the results of starting the plugin, and problems with anything', () => {
    const found = [
      finding('starts-with-settings', 'pass'),
      finding('frees-port', 'skipped'),
      finding('no-secret-files', 'problem'),
    ]

    expect(fromRunning(found)).toEqual(found)
  })

  it.each(['pass', 'skipped'] as const)('does not take a %s for a check of the files', (outcome) => {
    expect(fromRunning([
      finding('licence', outcome),
      finding('no-secret-files', outcome),
    ])).toEqual([])
  })

  it('does not finish when the container that ran the plugin has no results', () => {
    const read = findings().filter(x => fromRunning([x]).length === 0)

    expect(sortIntoLevels(read).result).toBe('unfinished')
    expect(sortIntoLevels([
      ...read,
      ...fromRunning(findings()),
    ]).result).toBe('passed')
  })
})
