import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { beforeEach, describe, expect, it } from 'vitest'

import { acceptReport, CHECKS_NUMBER, choosePlugins, describeForUi, readReport, recordReport } from './plugin-records.js'

const PLUGIN = 'homebridge-example'

function makeReport(change = {}) {
  return {
    plugin: PLUGIN,
    version: '1.2.0',
    date: '2026-12-27T10:00:00.000Z',
    result: 'passed',
    mustFix: [],
    needsPerson: [],
    warnings: [],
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

describe('recording a report', () => {
  it('remembers the last version that passed when a new one fails', () => {
    const { entry } = recordReport({}, makeReport())
    const next = recordReport(entry, makeReport({ version: '1.3.0', ...failed }))
    expect(next.change).toBe('failed')
    expect(next.entry.last).toMatchObject({
      version: '1.3.0',
      result: 'failed',
      problems: ['loads'],
    })
    expect(next.entry.passed.version).toBe('1.2.0')
  })

  it('tells nobody when a new version passes like the one before', () => {
    const { entry } = recordReport({}, makeReport())
    expect(recordReport(entry, makeReport({ version: '1.3.0' })).change).toBeNull()
  })

  it('does not change the result of a version, but takes its new warnings', () => {
    const { entry } = recordReport({}, makeReport())
    const again = recordReport(entry, makeReport({
      ...failed,
      warnings: [
        { check: 'not-archived' },
      ],
    }))
    expect(again.change).toBeNull()
    expect(again.entry.last.result).toBe('passed')
    expect(again.entry.warnings).toEqual(['not-archived'])
  })

  it('changes the result of a version when someone asked for it', () => {
    const { entry } = recordReport({}, makeReport(failed))
    expect(recordReport(entry, makeReport(), { again: true }).entry.last.result).toBe('passed')
  })

  it('changes the result of a version at once when there are new checks', () => {
    const { entry } = recordReport({}, makeReport())
    const stricter = makeReport({ ...failed, checks: 2 })
    const next = recordReport(entry, stricter)
    expect(next.change).toBe('failed')
    expect(next.entry.last).toMatchObject({ version: '1.2.0', checks: 2, result: 'failed' })
    // The weekly check after that
    expect(recordReport(next.entry, makeReport({ checks: 2 })).entry.last.result).toBe('failed')
    // A run that was already busy with the old checks
    expect(recordReport(next.entry, makeReport()).entry.last.result).toBe('failed')
  })

  it('tells nobody when new checks find only the problems that were known', () => {
    const { entry } = recordReport({}, makeReport(failed))
    expect(recordReport(entry, makeReport({ ...failed, checks: 2 })).change).toBeNull()
    const more = [
      ...failed.mustFix,
      { check: 'licence' },
    ]
    expect(recordReport(entry, makeReport({ ...failed, mustFix: more, checks: 2 })).change).toBe('failed')
  })

  it('ignores a check that did not finish', () => {
    const { entry } = recordReport({}, makeReport())
    expect(recordReport(entry, makeReport({ version: '1.3.0', result: 'unfinished' }))).toEqual({ entry, change: null })
  })
})

describe('recording a report after the team changed what it asks', () => {
  const before = {
    last: {
      version: '1.2.0',
      checks: CHECKS_NUMBER,
      date: '2026-12-27T10:00:00.000Z',
      result: 'failed',
      problems: ['no-secrets-in-log'],
    },
    recheck: '2026-12-28T10:00:00.000Z',
  }

  it('takes the new result of the same version', () => {
    const report = makeReport({ version: '1.2.0', checks: CHECKS_NUMBER, date: '2026-12-28T10:05:00.000Z' })
    const { entry, change } = recordReport(before, report)
    expect(entry.last).toMatchObject({ result: 'passed', problems: [] })
    expect(entry).not.toHaveProperty('recheck')
    expect(change).toBe('passed')
  })

  it('waits for the next check when this one was made before that', () => {
    const report = makeReport({ version: '1.2.0', checks: CHECKS_NUMBER, date: '2026-12-28T09:55:00.000Z' })
    expect(recordReport(before, report).entry).toMatchObject({ last: before.last, recheck: before.recheck })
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
  const entry = (version, checked) => ({
    last: { version },
    checked,
  })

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
        last: { version: '1.0.0', checks: 2 },
        checked: today,
      },
      'done-long-ago': {
        last: { version: '1.0.0', checks: 2 },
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
  const date = '2026-12-27T10:00:00.000Z'
  const passed = { version: '1.2.0', date }

  it('says only the result when the newest version passed', () => {
    expect(describeForUi({
      last: { ...passed, result: 'passed', problems: [] },
      passed,
      warnings: [],
    })).toEqual({
      check: { version: '1.2.0', date: '2026-12-27', ok: true },
      list: { review: 'unknown' },
    })
  })

  it('has a word for each warning that an author can fix, and the plugin is still certified', () => {
    const { newMustFix } = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../src/plugin-checks/checks-number.json'), 'utf8'))
    for (const check of newMustFix) {
      const { entry } = recordReport({}, makeReport({
        warnings: [
          { check },
        ],
      }))
      expect(describeForUi(entry), check).toMatchObject({
        check: { ok: true },
        warn: [
          expect.any(String),
        ],
      })
    }
  })

  it('shows the version that passed before next to a problem', () => {
    const last = {
      version: '1.3.0',
      date,
      result: 'failed',
      problems: ['loads'],
    }
    expect(describeForUi({
      last,
      passed,
      warnings: [
        'not-archived',
        'recent-version',
        'no-critical-vulnerabilities',
        'no-high-vulnerabilities',
      ],
    })).toEqual({
      check: {
        version: '1.3.0',
        date: '2026-12-27',
        ok: false,
        why: ['loads'],
      },
      passed: { version: '1.2.0', date: '2026-12-27' },
      // Homebridge could not load it, so nobody knows if it crashes
      list: {
        start: 'failed',
        crash: 'unknown',
        safe: 'unknown',
        open: 'unknown',
        current: 'warning',
        review: 'unknown',
      },
      warn: ['archived', 'old', 'security'],
    })
  })

  it('does not show an older version that only passed the checks from before', () => {
    const last = {
      version: '1.3.0',
      checks: 2,
      date,
      result: 'failed',
      problems: ['loads'],
    }
    expect(describeForUi({ last, passed })).not.toHaveProperty('passed')
    expect(describeForUi({
      last,
      passed: { ...passed, checks: 2 },
    })).toHaveProperty('passed')
  })

  it('does not call it a problem when a person has to look', () => {
    const last = {
      ...passed,
      result: 'needs-person',
      problems: ['no-secret-files'],
    }
    expect(describeForUi({ last }).check).not.toHaveProperty('ok')
  })

  it('never shows a pass for a plugin on hold', () => {
    const shown = describeForUi({
      last: {
        ...passed,
        version: '1.3.0',
        result: 'passed',
        problems: [],
      },
      passed,
    }, { reason: 'Deletes accessories' })
    expect(shown).toMatchObject({
      check: { ok: false },
      hold: 'Deletes accessories',
      warn: ['held'],
    })
    expect(shown).not.toHaveProperty('passed')
  })

  it('is not certified when the code of that version has a problem, until the next version', () => {
    const entry = version => ({
      last: {
        version,
        date,
        result: 'passed',
        problems: [],
      },
      passed: { version, date },
    })
    expect(describeForUi(entry('1.2.0'), undefined, { version: '1.2.0' })).toEqual({
      check: {
        version: '1.2.0',
        date: '2026-12-27',
        ok: false,
        why: ['code-review'],
      },
      list: { review: 'failed' },
    })
    expect(describeForUi(entry('1.3.0'), undefined, { version: '1.2.0' }).check.ok).toBe(true)
  })

  it('gives a line the colour of its worst check', () => {
    const report = changes => recordReport({}, makeReport({ noAnswer: [], ...changes })).entry
    const list = (changes, fine) => describeForUi(report(changes), undefined, undefined, fine).list
    const of = (...checks) => checks.map(check => ({ check }))
    const fine = { version: '1.2.0' }

    expect(list({}, fine)).toEqual({})
    expect(list({
      warnings: of('node-versions'),
    }, fine)).toEqual({ versions: 'warning' })
    expect(list({
      result: 'failed',
      mustFix: of('homebridge-version'),
      warnings: of('node-versions', 'homepage'),
      needsPerson: of('no-dynamic-code'),
    }, fine)).toEqual({ versions: 'failed', details: 'warning', safe: 'unknown' })
    expect(list({
      result: 'needs-person',
      needsPerson: of('runs-here'),
      noAnswer: ['survives-network-failure'],
    }, fine)).toEqual({ start: 'unknown', crash: 'unknown' })
  })

  it('only has a tick for the friendly review of the version that was checked', () => {
    const { entry } = recordReport({}, makeReport())
    expect(describeForUi(entry, undefined, undefined, { version: '1.2.0' }).list).toEqual({})
    expect(describeForUi(entry, undefined, undefined, { version: '1.1.0' }).list).toEqual({ review: 'unknown' })
  })

  it('has nothing to say about a plugin that was never checked', () => {
    expect(describeForUi(undefined, undefined)).toEqual({})
    expect(describeForUi({}, undefined)).toEqual({})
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
    save('verified-plugins.json', ['homebridge-verified'])
    save('plugin-authors.json', { '@homebridge-plugins/homebridge-scoped': 'someone' })
  })

  it('leaves out the Homebridge UI, as that is not a normal plugin', () => {
    save('verified-plugins.json', ['homebridge-verified', 'homebridge-config-ui-x'])
    save('reports/report.json', makeReport({ plugin: 'homebridge-config-ui-x' }))
    run(['record', 'reports'])

    expect(Object.keys(load('plugin-checks.json'))).toEqual(['@homebridge-plugins/homebridge-scoped', 'homebridge-verified'])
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
    expect(load('plugin-checks.json')['homebridge-verified'].last.version).toBe('1.2.0')
  })

  it('puts an approved plugin on the list, with what the person accepted', () => {
    save('report.json', makeReport({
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
    expect(load('plugin-checks.json')[PLUGIN]).toMatchObject({
      issue: 12,
      forkOf: 'homebridge-original',
      forkNote: 'Adds fans',
      last: { result: 'passed', problems: [] },
      passed: { version: '1.2.0' },
    })
    expect(load('accepted-findings.json')[PLUGIN]).toMatchObject([
      {
        check: 'no-secret-files',
        where: ['a.js'],
        by: 'someone',
      },
    ])
    expect(load('plugin-holds.json')).toEqual({})
    // The team only approves a plugin after reading its code
    expect(load('plugin-friendly-reviews.json')[PLUGIN]).toMatchObject({ version: '1.2.0' })
  })

  it('does not approve a plugin with a problem', () => {
    save('report.json', makeReport(failed))
    expect(run(['approve', 'report.json', 'someone'])).toMatchObject({
      ok: false,
      error: expect.stringContaining('fixed first'),
    })
    expect(fs.existsSync(path.join(folder, 'plugin-checks.json'))).toBe(false)
  })

  it('only puts a new plugin on the list when the warnings that its author can fix are solved', () => {
    save('plugin-checks.json', { 'homebridge-listed': {} })
    const approve = (plugin, check) => {
      save('report.json', makeReport({
        plugin,
        warnings: [
          { check },
        ],
      }))
      return run(['approve', 'report.json', 'someone'])
    }

    expect(approve(PLUGIN, 'licence')).toMatchObject({
      ok: false,
      error: expect.stringContaining('This plugin is new'),
    })
    expect(load('plugin-checks.json')).not.toHaveProperty(PLUGIN)
    expect(approve(PLUGIN, 'not-archived')).toMatchObject({ ok: true })
    expect(approve('homebridge-listed', 'licence')).toMatchObject({ ok: true })
  })

  it('keeps a problem from a code review until it is taken back, only for the version that was read', () => {
    save('plugin-checks.json', {
      [PLUGIN]: {
        last: { version: '1.2.0' },
      },
    })
    expect(run([
      'review-problem',
      PLUGIN,
      '1.1.0',
      'someone',
    ])).toMatchObject({ ok: false })
    expect(run([
      'review-problem',
      PLUGIN,
      '1.2.0',
      'someone',
    ])).toMatchObject({ ok: true })
    expect(load('plugin-code-reviews.json')[PLUGIN]).toMatchObject({ version: '1.2.0', by: 'someone' })
    expect(run(['review-fine', PLUGIN])).toMatchObject({ ok: true })
    expect(load('plugin-code-reviews.json')).toEqual({})
  })

  it('saves which versions were read and are fine, but never takes back a problem in that way', () => {
    save('plugin-checks.json', {
      'homebridge-a': {
        last: { version: '1.0.0' },
      },
      'homebridge-b': {
        last: { version: '2.0.0' },
      },
      '@b/homebridge-c': {
        last: { version: '1.0.0' },
      },
    })
    run([
      'review-problem',
      'homebridge-b',
      '2.0.0',
      'someone',
    ])
    expect(run([
      'reviews-fine',
      JSON.stringify([
        'homebridge-a@1.0.0',
        'homebridge-b@2.0.0',
        '@b/homebridge-c@0.9.0',
        'homebridge-not-listed@1.0.0',
      ]),
    ])).toMatchObject({ ok: true, saved: 1, skipped: 3 })
    expect(load('plugin-friendly-reviews.json')).toMatchObject({
      'homebridge-a': { version: '1.0.0' },
    })
    expect(Object.keys(load('plugin-code-reviews.json'))).toEqual(['homebridge-b'])

    run([
      'review-problem',
      'homebridge-a',
      '1.0.0',
      'someone',
    ])
    expect(load('plugin-friendly-reviews.json')).toEqual({})
    expect(run(['reviews-fine', 'x'])).toMatchObject({ ok: false })
  })

  it('gives a pass for one rule, and takes it back', () => {
    save('plugin-checks.json', {
      [PLUGIN]: {
        last: { version: '1.2.0' },
      },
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
    expect(load('plugin-checks.json')[PLUGIN].recheck).toEqual(expect.any(String))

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

  it('also gives a pass to a plugin that is not on the list yet', () => {
    expect(run([
      'give-pass',
      'homebridge-unknown',
      'no-secrets-in-log',
      'someone',
      'Why',
    ])).toMatchObject({ ok: true, listed: false })
    expect(fs.existsSync(path.join(folder, 'plugin-checks.json'))).toBe(false)
  })

  it('needs a reason for a hold', () => {
    expect(run(['hold', PLUGIN, 'someone', '  '])).toMatchObject({ ok: false })
  })

  it('records verified and scoped plugins, and skips broken reports and unknown plugins', () => {
    save('reports/a/levels.json', makeReport({ plugin: 'homebridge-verified', ...failed }))
    save('reports/b/levels.json', { plugin: 'nonsense' })
    save('reports/c/levels.json', makeReport({ plugin: 'homebridge-unknown' }))
    save('reports/d/levels.json', makeReport({ plugin: '@homebridge-plugins/homebridge-scoped' }))
    expect(run(['record', 'reports']).changes.map(x => [x.plugin, x.result])).toEqual([
      ['homebridge-verified', 'failed'],
      ['@homebridge-plugins/homebridge-scoped', 'passed'],
    ])
    expect(Object.keys(load('plugin-checks.json'))).toEqual(['@homebridge-plugins/homebridge-scoped', 'homebridge-verified'])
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
