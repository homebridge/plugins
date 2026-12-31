import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { beforeEach, describe, expect, it } from 'vitest'

import { acceptReport, CHECKS_NUMBER, choosePlugins, describeForUi, readReport, recordReport, settle, updateGone } from './plugin-records.js'

const PLUGIN = 'homebridge-example'

function makeReport(change = {}) {
  return {
    plugin: PLUGIN,
    version: '1.2.0',
    date: '2026-12-27T10:00:00.000Z',
    result: 'passed',
    mustFix: [],
    needsPerson: [],
    ...change,
  }
}
const failed = {
  result: 'failed',
  mustFix: [
    { check: 'loads' },
    { check: 'loads' },
  ],
}

describe('reading a report', () => {
  it('takes a normal one', () => {
    expect(readReport(makeReport())).toEqual(makeReport())
  })

  it.each([
    ['another shape', null],
    [
      'a wrong name',
      makeReport({ plugin: '../../etc' }),
    ],
    [
      'a name that is part of every object',
      makeReport({ plugin: '__proto__' }),
    ],
    [
      'an unknown result',
      makeReport({ result: 'great' }),
    ],
    [
      'a wrong version',
      makeReport({ version: '1.2.0 <script>' }),
    ],
    [
      'a pass without a version',
      makeReport({ version: '' }),
    ],
    [
      'a finding with something else in it',
      makeReport({
        needsPerson: [
          {
            check: 'x',
            where: [{}],
          },
        ],
      }),
    ],
    [
      'a number of the checks that does not exist yet',
      makeReport({ checks: CHECKS_NUMBER + 1 }),
    ],
  ])('refuses %s', (_, report) => {
    expect(() => readReport(report)).toThrow('could not be read')
  })
})

// A plugin whose code was read
const READ = { applied: '2026-12-01', codeRead: '1.0.0' }
function points(...checks) {
  return {
    result: 'failed',
    mustFix: checks.map(check => ({ check })),
  }
}

describe('what is open', () => {
  it('waits for a first check, and then for a look at the code', () => {
    expect(settle({}).open).toEqual(['first-check'])
    const { entry } = recordReport({}, makeReport())
    expect(entry.open).toEqual(['code-review'])
    expect(entry).not.toHaveProperty('certified')
  })

  it('never saves a hint, so that it cannot change a shield', () => {
    const hints = [
      {
        check: 'stable-accessory-id',
        where: ['index.js:1'],
        message: 'x',
      },
    ]
    expect(recordReport(READ, readReport(makeReport({ hints })))).toEqual(recordReport(READ, makeReport()))
    expect(() => readReport(makeReport({
      hints: [
        { check: 1 },
      ],
    }))).toThrow('could not be read')
  })

  it('is empty when all is fine, and then the plugin is certified', () => {
    const { entry } = recordReport(READ, makeReport())
    expect(entry.open).toEqual([])
    expect(entry.certified).toBe('2026-12-27')
    // It keeps its first day
    expect(settle({
      ...entry,
      hold: { reason: 'Wait' },
    })).toMatchObject({
      certified: '2026-12-27',
      open: ['on-hold'],
    })
  })

  it('has every check that is not fine, whoever has to do something', () => {
    const { entry } = recordReport(READ, makeReport({
      ...points('loads', 'licence'),
      needsPerson: [
        { check: 'no-dynamic-code' },
      ],
    }))
    expect(entry.open).toEqual(['licence', 'loads', 'no-dynamic-code'])
  })

  it('stays the same for a new version, until something is found in it', () => {
    const { entry } = recordReport(READ, makeReport())
    expect(recordReport(entry, makeReport({ version: '1.3.0' })).entry.open).toEqual([])
    expect(recordReport(entry, makeReport({ version: '1.3.0', ...failed })).entry.open).toEqual(['loads'])
  })

  it('keeps a problem in the code until a newer version was read', () => {
    const { entry } = recordReport({
      ...READ,
      codeProblem: { version: '1.1.0' },
    }, makeReport())
    expect(entry.open).toEqual(['code-review'])
  })
})

describe('recording a report', () => {
  it('tells nobody when a new version passes like the one before', () => {
    const { entry } = recordReport({}, makeReport())
    expect(recordReport(entry, makeReport({ version: '1.3.0' })).change).toBeNull()
    expect(recordReport(entry, makeReport({ version: '1.3.0', ...failed })).change).toBe('failed')
  })

  it('does not change what a version got, but takes what can change without a new version', () => {
    const { entry } = recordReport(READ, makeReport(points('licence')))
    const later = recordReport(entry, makeReport(points('loads', 'recent-version')))
    expect(later.entry.open).toEqual(['licence', 'recent-version'])
    expect(later.change).toBe('failed')
    const solved = recordReport(later.entry, makeReport(points('licence')))
    expect(solved.entry.open).toEqual(['licence'])
  })

  it('makes a certified plugin wait when it gets old, and certifies it again after a new version', () => {
    const { entry } = recordReport(READ, makeReport())
    const old = recordReport(entry, makeReport(points('recent-version')))
    expect(old).toMatchObject({
      change: 'failed',
      entry: {
        open: ['recent-version'],
      },
    })
    expect(recordReport(old.entry, makeReport({ version: '1.3.0' })).entry.open).toEqual([])
  })

  it('keeps the last answer when there is no new one', () => {
    const { entry } = recordReport(READ, makeReport(points('licence', 'no-high-vulnerabilities')))
    const later = makeReport({
      ...points('licence'),
      noAnswer: ['no-high-vulnerabilities'],
    })
    expect(recordReport(entry, later).entry.open).toEqual(['licence', 'no-high-vulnerabilities'])
  })

  it('changes the result of a version when someone asked for it', () => {
    const { entry } = recordReport(READ, makeReport(failed))
    expect(recordReport(entry, makeReport(), { again: true }).entry.open).toEqual([])
  })

  it('changes the result of a version at once when there are new checks', () => {
    const { entry } = recordReport(READ, makeReport())
    const next = recordReport(entry, makeReport({ ...failed, checks: 2 }))
    expect(next.change).toBe('failed')
    expect(next.entry).toMatchObject({
      version: '1.2.0',
      checks: 2,
      open: ['loads'],
    })
    // The weekly check after that
    expect(recordReport(next.entry, makeReport({ checks: 2 })).entry.open).toEqual(['loads'])
    // A run that was already busy with the old checks
    expect(recordReport(next.entry, makeReport()).entry.open).toEqual(['loads'])
  })

  it('tells nobody when new checks find only the problems that were known', () => {
    const { entry } = recordReport({}, makeReport(failed))
    expect(recordReport(entry, makeReport({ ...failed, checks: 2 })).change).toBeNull()
    expect(recordReport(entry, makeReport({
      ...points('loads', 'licence'),
      checks: 2,
    })).change).toBe('failed')
  })

  it('ignores a check that is older than the last one', () => {
    const { entry } = recordReport(READ, makeReport({ version: '1.3.0', date: '2026-12-29T20:58:00.000Z' }))
    const older = makeReport({ ...failed, date: '2026-12-29T20:45:00.000Z' })
    expect(recordReport(entry, older)).toEqual({ entry, change: null })
    expect(recordReport(entry, older, { again: true })).toEqual({ entry, change: null })
  })

  it('ignores a check that did not finish', () => {
    const { entry } = recordReport({}, makeReport())
    expect(recordReport(entry, makeReport({ version: '1.3.0', result: 'unfinished' }))).toEqual({ entry, change: null })
  })
})

describe('recording a report after the team changed what it asks', () => {
  const before = settle({
    ...READ,
    version: '1.2.0',
    checks: CHECKS_NUMBER,
    tested: '2026-12-27T10:00:00.000Z',
    open: ['no-secrets-in-log'],
    recheck: '2026-12-28T10:00:00.000Z',
  })

  it('takes the new result of the same version', () => {
    const { entry, change } = recordReport(before, makeReport({ checks: CHECKS_NUMBER, date: '2026-12-28T10:05:00.000Z' }))
    expect(entry.open).toEqual([])
    expect(entry).not.toHaveProperty('recheck')
    expect(change).toBe('passed')
  })

  it('waits for the next check when this one was made before that', () => {
    const { entry } = recordReport(before, makeReport({ checks: CHECKS_NUMBER, date: '2026-12-28T09:55:00.000Z' }))
    expect(entry).toMatchObject({ open: before.open, recheck: before.recheck })
  })
})

describe('accepting findings', () => {
  it('leaves a pass as it is', () => {
    const pass = {
      check: 'no-secret-files',
      reason: 'It is needed.',
      by: 'one',
      date: 'x',
    }
    const report = makeReport({
      needsPerson: [
        {
          check: 'no-secret-files',
          where: ['a.js'],
        },
      ],
    })
    expect(acceptReport([pass], report, 'two', 'y')).toEqual([
      pass,
      expect.objectContaining({
        where: ['a.js'],
      }),
    ])
  })

  it('adds new files to the ones that were accepted before', () => {
    const before = [
      {
        check: 'no-secret-files',
        where: ['a.js'],
        by: 'one',
        date: 'x',
      },
    ]
    const report = makeReport({
      needsPerson: [
        {
          check: 'no-secret-files',
          where: ['b.js'],
        },
        { check: 'platform-plugin' },
      ],
    })
    expect(acceptReport(before, report, 'two', 'y')).toEqual([
      {
        check: 'no-secret-files',
        where: ['a.js', 'b.js'],
        by: 'two',
        date: 'y',
      },
      {
        check: 'platform-plugin',
        where: [],
        by: 'two',
        date: 'y',
      },
    ])
    expect(before[0].where).toEqual(['a.js'])
  })
})

describe('choosing what to check', () => {
  const now = Date.parse('2026-12-27T10:00:00Z')
  const entry = (version, checked) => ({ version, checked })

  it('starts with new versions, then takes the ones that waited longest', () => {
    const records = {
      'fresh': entry('1.0.0', '2026-12-26T10:00:00Z'),
      'old': entry('1.0.0', '2026-12-10T10:00:00Z'),
      'oldest': entry('1.0.0', '2026-12-01T10:00:00Z'),
      'new-version': entry('1.0.0', '2026-12-26T10:00:00Z'),
      'never-checked': {},
      'gone-from-npm': entry('1.0.0', '2026-12-01T10:00:00Z'),
    }
    const latest = {
      'fresh': '1.0.0',
      'old': '1.0.0',
      'oldest': '1.0.0',
      'new-version': '1.1.0',
      'never-checked': '1.0.0',
    }
    expect(choosePlugins(records, latest, 10, now, 1)).toEqual([
      'new-version',
      'never-checked',
      'oldest',
      'old',
    ])
    expect(choosePlugins(records, latest, 1, now, 1)).toEqual(['new-version'])
  })

  it('starts with plugins where the team changed what it asks', () => {
    const records = {
      'new-version': entry('1.0.0', '2026-12-26T10:00:00Z'),
      'asked': {
        ...entry('1.0.0', '2026-12-26T10:00:00Z'),
        recheck: '2026-12-27T09:00:00Z',
      },
    }
    expect(choosePlugins(records, { 'new-version': '1.1.0', 'asked': '1.0.0' }, 10, now, 1)).toEqual(['asked', 'new-version'])
  })

  it('takes all plugins again after a new check, until each has a result with that number', () => {
    const today = '2026-12-27T09:00:00Z'
    const records = {
      'done': {
        version: '1.0.0',
        checks: 2,
        checked: today,
      },
      'done-long-ago': {
        version: '1.0.0',
        checks: 2,
        checked: '2026-12-01T10:00:00Z',
      },
      'before-the-numbers': entry('1.0.0', today),
      'new-version': entry('1.0.0', today),
    }
    const latest = {
      'done': '1.0.0',
      'done-long-ago': '1.0.0',
      'before-the-numbers': '1.0.0',
      'new-version': '1.1.0',
    }
    expect(choosePlugins(records, latest, 10, now, 2)).toEqual(['new-version', 'before-the-numbers', 'done-long-ago'])
    expect(choosePlugins(records, latest, 10, now, 1)).toEqual(['new-version', 'done-long-ago'])
  })
})

describe('what the Homebridge UI gets', () => {
  const show = (entry, report) => describeForUi(recordReport(entry, makeReport(report)).entry)

  it('has nothing open for a certified plugin', () => {
    expect(show(READ)).toEqual({ open: [], version: '1.2.0', checked: '2026-12-27' })
  })

  it('says what is open, and who has to do something in each line of the list', () => {
    expect(show({}, {
      ...points('homebridge-version', 'node-versions'),
      needsPerson: [
        { check: 'no-dynamic-code' },
      ],
      noAnswer: ['survives-network-failure'],
    })).toEqual({
      open: [
        'code-review',
        'homebridge-version',
        'no-dynamic-code',
        'node-versions',
      ],
      wait: ['code-review', 'no-dynamic-code'],
      version: '1.2.0',
      checked: '2026-12-27',
      list: {
        versions: 'fix',
        crash: 'wait',
        safe: 'wait',
        review: 'wait',
      },
    })
  })

  it('asks the author to do something about a problem in the code of this version', () => {
    const problem = version => ({
      codeProblem: { version },
    })
    expect(show(problem('1.2.0')).list).toEqual({ review: 'fix' })
    expect(show(problem('1.2.0'))).not.toHaveProperty('wait')
    expect(show(problem('1.1.0')).list).toEqual({ review: 'wait' })
    expect(show(problem('1.1.0')).wait).toEqual(['code-review'])
  })

  it('does not count what our computer could not test, when the plugin is certified', () => {
    expect(show(READ, {
      noAnswer: ['loads'],
    })).not.toHaveProperty('list')
  })

  it('has no version before the first check', () => {
    expect(describeForUi(settle({ applied: '2026-12-28', issue: 12 }))).toEqual({
      open: ['first-check'],
      wait: ['first-check'],
    })
  })

  it('shows why a plugin is on hold', () => {
    const { entry } = recordReport(READ, makeReport())
    expect(describeForUi(settle({
      ...entry,
      hold: { reason: 'Deletes accessories', by: 'someone' },
    })))
      .toMatchObject({
        open: ['on-hold'],
        hold: 'Deletes accessories',
      })
  })

  it('has nothing to say about a plugin that is not in the program', () => {
    expect(describeForUi(undefined)).toEqual({})
  })
})

describe('a plugin that is gone from npm', () => {
  const { entry } = recordReport(READ, makeReport())
  const program = { [PLUGIN]: entry, 'homebridge-other': entry }
  const gone = structuredClone(program)
  const changed = updateGone(gone, [PLUGIN], ['homebridge-other'], '2027-01-02T10:00:00.000Z')

  it('is not certified any more, and shows that it cannot be installed', () => {
    expect(entry.open).toEqual([])
    expect(changed).toEqual({
      gone: [PLUGIN],
      back: [],
    })
    expect(gone[PLUGIN]).toMatchObject({
      gone: '2027-01-02',
      open: ['not-on-npm'],
    })
    expect(describeForUi(gone[PLUGIN])).toMatchObject({
      open: ['not-on-npm'],
      list: { install: 'fix' },
    })
    expect(gone['homebridge-other']).toEqual(entry)
  })

  it('is no news the next day, and stays like that when npm gives no answer', () => {
    const next = structuredClone(gone)
    expect(updateGone(next, [PLUGIN], [])).toEqual({ gone: [], back: [] })
    expect(updateGone(next, [], [])).toEqual({ gone: [], back: [] })
    expect(next).toEqual(gone)
  })

  it('is certified again when it is back, or when the checks could install it', () => {
    const back = structuredClone(gone)
    expect(updateGone(back, [], [PLUGIN])).toEqual({
      gone: [],
      back: [PLUGIN],
    })
    expect(back).toEqual(program)
    expect(recordReport(gone[PLUGIN], makeReport({ date: '2027-01-03T10:00:00.000Z' })).entry.open).toEqual([])
  })
})

describe('the command', () => {
  const script = path.resolve(import.meta.dirname, 'plugin-records.js')
  let folder
  const save = (file, data) => {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true })
    fs.writeFileSync(path.join(folder, file), JSON.stringify(data))
  }
  const load = file => JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8'))
  const run = (args, env = {}) => {
    try {
      return JSON.parse(execFileSync(process.execPath, [script, ...args], {
        cwd: folder,
        env: {
          ...process.env,
          ...env,
        },
        encoding: 'utf8',
        stdio: 'pipe',
      }))
    } catch (e) {
      return JSON.parse(e.stdout)
    }
  }

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-records-'))
    save('certified-program.json', {
      'homebridge-verified': { applied: '2022-10-22', verified: true },
    })
    save('plugin-authors.json', { '@homebridge-plugins/homebridge-scoped': 'someone' })
  })

  it('leaves out the Homebridge UI, as that is not a normal plugin', () => {
    const ui = {
      applied: '2020-01-01',
      verified: true,
      open: ['first-check'],
    }
    save('certified-program.json', { 'homebridge-config-ui-x': ui })
    save('reports/report.json', makeReport({ plugin: 'homebridge-config-ui-x' }))
    expect(run(['record', 'reports']).changes).toEqual([])
    expect(load('certified-program.json')['homebridge-config-ui-x']).toEqual(ui)
  })

  it('takes a plugin into the program as soon as it applied, and not because of a result', () => {
    save('reports/levels.json', makeReport(failed))
    run(['record', 'reports'])
    expect(load('certified-program.json')).not.toHaveProperty(PLUGIN)

    expect(run(['apply', PLUGIN, '12'])).toMatchObject({ ok: true, plugin: PLUGIN, added: true })
    const applied = load('certified-program.json')[PLUGIN]
    expect(applied).toEqual({
      applied: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
      issue: 12,
      open: ['first-check'],
    })

    run(['record', 'reports'])
    expect(load('certified-program.json')[PLUGIN]).toMatchObject({
      applied: applied.applied,
      issue: 12,
      open: ['code-review', 'loads'],
    })
  })

  it('keeps what is known about a plugin that applies again', () => {
    const certified = settle({
      applied: '2020-01-01',
      verified: true,
      tested: '2026-12-20',
      version: '1.2.0',
      codeRead: '1.2.0',
      issue: 5,
      open: [],
    })
    save('certified-program.json', { [PLUGIN]: certified })
    expect(run(['apply', PLUGIN, '12']).added).toBe(false)
    expect(load('certified-program.json')[PLUGIN]).toEqual({ ...certified, issue: 12 })
  })

  it('keeps a plugin with two open requests in the program when the second one is closed', () => {
    save('certified-program.json', {})
    run(['apply', PLUGIN, '12'])
    expect(run(['apply', PLUGIN, '13'])).toMatchObject({ ok: true, added: false })
    expect(run(['leave', '13']).plugins).toEqual([])
    expect(load('certified-program.json')[PLUGIN].issue).toBe(12)
    expect(run(['leave', '12']).plugins).toEqual([PLUGIN])
  })

  it('takes out the wrong plugin when the name in the request was corrected', () => {
    save('certified-program.json', {})
    run(['apply', 'homebridge-exampel', '12'])
    run(['apply', 'homebridge-other', '13'])
    run(['apply', PLUGIN, '12'])
    const program = load('certified-program.json')
    expect(program).toMatchObject({
      [PLUGIN]: { issue: 12 },
      'homebridge-other': { issue: 13 },
    })
    expect(program).not.toHaveProperty('homebridge-exampel')
  })

  it.each([
    ['../../etc', '12'],
    ['homebridge-config-ui-x', '12'],
    [PLUGIN, ''],
  ])('refuses the application of %s with request "%s"', (plugin, issue) => {
    const before = load('certified-program.json')
    expect(run(['apply', plugin, issue]).ok).toBe(false)
    expect(load('certified-program.json')).toEqual(before)
  })

  it('saves the only report, which GitHub puts in no folder of its own', () => {
    save('reports/levels.json', makeReport({ plugin: 'homebridge-verified' }))
    const record = (...names) => run(['record', 'reports'], {
      EXPECTED: JSON.stringify(names),
    }).changes

    // It can be from the job of another plugin
    expect(record('homebridge-verified', '@homebridge-plugins/homebridge-scoped')).toEqual([])
    expect(record('@homebridge-plugins/homebridge-scoped')).toEqual([])
    expect(record('homebridge-verified')).toMatchObject([
      { plugin: 'homebridge-verified', file: 'levels.json' },
    ])
    expect(load('certified-program.json')['homebridge-verified'].version).toBe('1.2.0')
  })

  it('certifies an approved plugin, with what the person accepted', () => {
    save('report.json', makeReport({
      checks: CHECKS_NUMBER,
      result: 'needs-person',
      needsPerson: [
        {
          check: 'no-secret-files',
          where: ['a.js'],
        },
      ],
      forkOf: 'homebridge-original',
      forkNote: 'Adds fans',
    }))
    save('certified-program.json', {
      [PLUGIN]: {
        applied: '2026-12-20',
        codeProblem: { version: '1.1.0' },
      },
    })
    run(['hold', PLUGIN, 'someone', 'Wait'])
    expect(run([
      'approve',
      'report.json',
      'someone',
      '12',
    ])).toEqual({
      ok: true,
      plugin: PLUGIN,
      version: '1.2.0',
      added: true,
      held: true,
    })
    const entry = load('certified-program.json')[PLUGIN]
    expect(entry).toMatchObject({
      applied: '2026-12-20',
      issue: 12,
      forkOf: 'homebridge-original',
      forkNote: 'Adds fans',
      version: '1.2.0',
      // The team only approves a plugin after reading its code
      codeRead: '1.2.0',
      certified: expect.any(String),
      open: [],
    })
    expect(entry).not.toHaveProperty('hold')
    expect(entry).not.toHaveProperty('codeProblem')
    expect(load('accepted-findings.json')[PLUGIN]).toMatchObject([
      {
        check: 'no-secret-files',
        where: ['a.js'],
        by: 'someone',
      },
    ])
  })

  it('takes a plugin out of the program when its request is closed, but not one that was certified, verified or stopped', () => {
    const entry = { applied: '2026-12-20', issue: 12 }
    save('certified-program.json', {
      'homebridge-gone': entry,
      'homebridge-another-request': { ...entry, issue: 13 },
      'homebridge-certified': { ...entry, certified: '2026-12-21' },
      'homebridge-verified': { ...entry, verified: true },
      'homebridge-stopped': {
        ...entry,
        hold: { reason: 'Wait' },
      },
      '@homebridge-plugins/homebridge-scoped': entry,
    })
    expect(run(['leave', '12'])).toMatchObject({
      ok: true,
      plugins: ['homebridge-gone'],
    })
    expect(Object.keys(load('certified-program.json'))).toHaveLength(5)
    expect(run(['leave', '']).plugins).toEqual([])
  })

  it('does not approve an older version when a newer one was checked after it', () => {
    const newer = recordReport(READ, makeReport({
      ...points('licence'),
      version: '1.3.0',
      date: '2027-01-02T10:00:00.000Z',
    })).entry
    const approve = (date) => {
      save('certified-program.json', { [PLUGIN]: newer })
      save('report.json', makeReport({ checks: CHECKS_NUMBER, date }))
      return run(['approve', 'report.json', 'someone'])
    }
    expect(approve('2027-01-01T10:00:00.000Z')).toMatchObject({
      ok: false,
      error: expect.stringContaining('Version 1.3.0 was checked after'),
    })
    expect(load('certified-program.json')[PLUGIN]).toEqual(newer)
    expect(approve('2027-01-03T10:00:00.000Z').ok).toBe(true)
  })

  it('does not approve a result of older checks', () => {
    save('report.json', makeReport({ checks: CHECKS_NUMBER - 1 }))
    expect(run(['approve', 'report.json', 'someone'])).toMatchObject({
      ok: false,
      error: expect.stringContaining('`/check`'),
    })
    expect(load('certified-program.json')).not.toHaveProperty(PLUGIN)
  })

  it.each(['loads', 'licence', 'not-archived'])('does not approve a plugin with a problem: %s', (check) => {
    save('report.json', makeReport(points(check)))
    expect(run(['approve', 'report.json', 'someone'])).toMatchObject({
      ok: false,
      error: expect.stringContaining('fixed first'),
    })
    expect(load('certified-program.json')).not.toHaveProperty(PLUGIN)
  })

  it('keeps a problem from a code review until it is taken back, only for the version that was read', () => {
    const problem = version => run([
      'review-problem',
      PLUGIN,
      version,
      'someone',
    ])
    save('certified-program.json', {
      [PLUGIN]: recordReport({ codeRead: '1.2.0' }, makeReport()).entry,
    })
    expect(problem('1.1.0')).toMatchObject({ ok: false })
    expect(problem('1.2.0')).toMatchObject({ ok: true })
    const entry = load('certified-program.json')[PLUGIN]
    expect(entry).toMatchObject({
      codeProblem: { version: '1.2.0', by: 'someone' },
      open: ['code-review'],
    })
    // It cannot be both
    expect(entry).not.toHaveProperty('codeRead')
    expect(run(['review-fine', PLUGIN, '1.2.0'])).toMatchObject({ ok: true })
    expect(load('certified-program.json')[PLUGIN]).toMatchObject({ codeRead: '1.2.0', open: [] })
    expect(load('certified-program.json')[PLUGIN]).not.toHaveProperty('codeProblem')
  })

  it('saves which versions were read and are fine, but never takes back a problem in that way', () => {
    const entry = version => recordReport({}, makeReport({ version })).entry
    save('certified-program.json', {
      'homebridge-a': entry('1.0.0'),
      'homebridge-b': {
        ...entry('2.0.0'),
        codeProblem: { version: '2.0.0' },
      },
      '@b/homebridge-c': entry('1.0.0'),
      'homebridge-waits': settle({}),
    })
    expect(run([
      'reviews-fine',
      JSON.stringify([
        'homebridge-a@1.0.0',
        'homebridge-b@2.0.0',
        '@b/homebridge-c@0.9.0',
        'homebridge-not-listed@1.0.0',
        'homebridge-waits@undefined',
      ]),
    ])).toMatchObject({ ok: true, saved: 1, skipped: 4 })
    const program = load('certified-program.json')
    expect(Object.keys(program).filter(x => program[x].codeRead)).toEqual(['homebridge-a'])
    expect(program['homebridge-b'].codeProblem.version).toBe('2.0.0')
    expect(run(['reviews-fine', 'x'])).toMatchObject({ ok: false })
  })

  it('gives a pass for one rule, and takes it back', () => {
    save('certified-program.json', {
      [PLUGIN]: { version: '1.2.0' },
    })
    const seen = {
      check: 'no-secret-files',
      where: ['a.js'],
      by: 'one',
      date: 'x',
    }
    save('accepted-findings.json', {
      [PLUGIN]: [seen],
    })
    const give = reason => run([
      'give-pass',
      PLUGIN,
      'no-secrets-in-log',
      'someone',
      reason,
    ])

    expect(give('First')).toMatchObject({ ok: true, listed: true })
    expect(give(' The key\nis not a secret. ')).toMatchObject({ ok: true, rule: 'no-secrets-in-log' })
    expect(load('accepted-findings.json')[PLUGIN]).toEqual([
      seen,
      {
        check: 'no-secrets-in-log',
        reason: 'The key is not a secret.',
        by: 'someone',
        date: expect.any(String),
      },
    ])
    expect(load('certified-program.json')[PLUGIN].recheck).toEqual(expect.any(String))

    expect(run(['end-pass', PLUGIN, 'no-secrets-in-log'])).toMatchObject({ ok: true })
    expect(load('accepted-findings.json')).toEqual({
      [PLUGIN]: [seen],
    })
    // That is not a pass, but something that a person looked at
    expect(run(['end-pass', PLUGIN, 'no-secret-files'])).toMatchObject({ ok: false })
  })

  it('needs a reason and a real rule for a pass', () => {
    expect(run([
      'give-pass',
      PLUGIN,
      'no-secrets-in-log',
      'someone',
      ' ',
    ])).toMatchObject({ ok: false })
    expect(run([
      'give-pass',
      PLUGIN,
      'none',
      'someone',
      'Why',
    ])).toMatchObject({ ok: false })
    expect(fs.existsSync(path.join(folder, 'accepted-findings.json'))).toBe(false)
  })

  it('also gives a pass to a plugin that is not in the program yet', () => {
    expect(run([
      'give-pass',
      'homebridge-unknown',
      'no-secrets-in-log',
      'someone',
      'Why',
    ])).toMatchObject({ ok: true, listed: false })
    expect(load('certified-program.json')).not.toHaveProperty('homebridge-unknown')
  })

  it('needs a reason for a hold, and a plugin of the program', () => {
    expect(run([
      'hold',
      'homebridge-verified',
      'someone',
      '  ',
    ])).toMatchObject({
      ok: false,
      error: expect.stringContaining('reason'),
    })
    expect(run(['hold', PLUGIN, 'someone', 'Wait'])).toMatchObject({
      ok: false,
      error: expect.stringContaining('not in the program'),
    })
  })

  it('records the plugins of the program and co-maintained ones, and skips broken reports and unknown plugins', () => {
    save('reports/a/levels.json', makeReport({ plugin: 'homebridge-verified', ...failed }))
    save('reports/b/levels.json', { plugin: 'nonsense' })
    save('reports/c/levels.json', makeReport({ plugin: 'homebridge-unknown' }))
    save('reports/d/levels.json', makeReport({ plugin: '@homebridge-plugins/homebridge-scoped' }))
    expect(run(['record', 'reports']).changes.map(x => [x.plugin, x.result])).toEqual([
      ['homebridge-verified', 'failed'],
      ['@homebridge-plugins/homebridge-scoped', 'passed'],
    ])
    expect(Object.keys(load('certified-program.json'))).toEqual(['@homebridge-plugins/homebridge-scoped', 'homebridge-verified'])
  })

  it('does not let one plugin give a result to another', () => {
    save('reports/report-0/levels.json', makeReport({ plugin: 'homebridge-verified' }))
    const names = ['homebridge-bad', 'homebridge-verified']
    expect(run(['record', 'reports'], {
      EXPECTED: JSON.stringify(names),
    }).changes).toEqual([])
    expect(run(['record', 'reports'], {
      EXPECTED: JSON.stringify(names.toReversed()),
    }).changes).toHaveLength(1)
  })
})
