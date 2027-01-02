import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

describe('the files for the Homebridge UI', () => {
  let folder
  const load = file => JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8'))

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sort-json-files-'))
    fs.mkdirSync(path.join(folder, 'assets'))
    const files = {
      'certified-program.json': {
        'homebridge-verified': {
          applied: '2022-10-22',
          verified: true,
          open: ['first-check'],
        },
        'homebridge-orange-again': {
          applied: '2026-12-01',
          certified: '2026-12-20',
          version: '1.0.0',
          tested: '2026-12-29T10:00:00.000Z',
          codeRead: '1.0.0',
          open: ['licence'],
        },
        'homebridge-green': {
          applied: '2026-12-01',
          certified: '2026-12-20',
          version: '2.1.0',
          tested: '2026-12-29T10:00:00.000Z',
          codeRead: '2.1.0',
          open: [],
        },
        // The checks do not fit the Homebridge UI itself
        'homebridge-config-ui-x': {
          applied: '2020-01-01',
          open: [],
        },
        'homebridge-applied': {
          applied: '2026-12-29',
          issue: 12,
          open: ['first-check'],
        },
      },
      'verified-plus-plugins.json': [],
      'hidden-plugins.json': [],
      'unmaintained-plugins.json': [],
      'has-scope-plugins.json': [],
      'plugin-authors.json': {},
      'plugin-names.json': {},
      'plugin-changelogs.json': {},
      'plugin-icons.json': {},
      'plugin-stars.json': {},
      'plugin-downloads.json': {},
      'accepted-findings.json': {},
    }
    for (const [file, data] of Object.entries(files)) {
      fs.writeFileSync(path.join(folder, file), JSON.stringify(data))
    }
    execFileSync(process.execPath, [
      path.resolve(import.meta.dirname, 'sort-json-files.js'),
    ], { cwd: folder, stdio: 'pipe' })
  })
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }))

  it('counts and lists the certified plugins', () => {
    expect(load('assets/certified-stats.json')).toEqual({ certified: 1, awaiting: 3, total: 4 })
    expect(fs.readFileSync(path.join(folder, 'assets/certified-plugins.csv'), 'utf8')).toBe([
      'Plugin,Version,First certified,Link',
      'homebridge-green,2.1.0,2026-12-20,https://www.npmjs.com/package/homebridge-green',
      '',
    ].join('\n'))
  })

  it('says since when a plugin was verified or certified, also when something is open now', () => {
    const plugins = load('assets/plugins-v3.min.json')
    expect(plugins['homebridge-verified'].reviewed).toBe('2022-10-22')
    expect(plugins['homebridge-orange-again']).toMatchObject({
      reviewed: '2026-12-20',
      open: ['licence'],
    })
    expect(plugins['homebridge-applied']).not.toHaveProperty('reviewed')
  })

  it('shows older versions of the Homebridge UI which plugins were verified or certified', () => {
    const plugins = load('assets/plugins-v2.min.json')
    expect(plugins['homebridge-verified']).toEqual({ v: 1 })
    expect(plugins['homebridge-green']).toEqual({ v: 1 })
    expect(plugins['homebridge-orange-again']).toEqual({ v: 1 })
    expect(plugins['homebridge-applied']).toEqual({})
    expect(load('verified-plugins.json').sort()).toEqual(['homebridge-green', 'homebridge-orange-again', 'homebridge-verified'])
  })
})
