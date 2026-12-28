import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { badgeMarkdown, describeBadge, writeBadges } from './badges.js'

describe('the text of a badge', () => {
  it.each([
    [
      'certified',
      {
        check: { ok: true },
      },
    ],
    [
      'certified',
      {
        check: { ok: true },
        warn: ['archived'],
      },
    ],
    [
      'not certified',
      {
        check: { ok: false },
      },
    ],
    [
      'on hold',
      {
        check: { ok: false },
        hold: 'It breaks Homebridge.',
      },
    ],
    [
      'on hold',
      { hold: 'It breaks Homebridge.' },
    ],
    // Waits for a person, or was never checked
    [
      'not certified yet',
      { check: {} },
    ],
    [
      'not certified yet',
      { reviewed: '2022-10-22' },
    ],
  ])('says "%s" for %j', (message, plugin) => {
    expect(describeBadge(plugin).message).toBe(message)
  })

  it('only has the colour of Homebridge when the plugin is certified', () => {
    const color = plugin => describeBadge(plugin).color
    expect(new Set([
      color({
        check: { ok: true },
      }),
      color({
        check: { ok: false },
      }),
      color({}),
    ]).size).toBe(3)
  })
})

it('gives the badge in three styles, all with the same data', () => {
  const badges = badgeMarkdown('@author/homebridge-example')
  expect(new Set(badges).size).toBe(3)
  for (const badge of badges) {
    expect(badge).toMatch(/^\[!\[certified-by-homebridge\]\(https:\/\/img\.shields\.io\/endpoint\?url=[^&)]+\/assets\/badges\/@author\/homebridge-example\.json&[^)]+\)\]\([^)]+\)$/)
  }
})

describe('the files of the badges', () => {
  let folder
  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'badges-'))
  })
  afterEach(() => {
    fs.rmSync(folder, { recursive: true, force: true })
  })
  const files = () => fs.readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter(x => x.isFile())
    .map(x => path.relative(folder, path.join(x.parentPath, x.name)))
    .toSorted()

  it('writes one for each plugin on the list, and removes old ones', () => {
    fs.mkdirSync(path.join(folder, '@old'))
    fs.writeFileSync(path.join(folder, '@old/homebridge-gone.json'), '{}')
    writeBadges(folder, {
      '@author/homebridge-example': {
        check: { ok: true },
      },
      'homebridge-reviewed': { reviewed: '2022-10-22' },
      '@homebridge-plugins/homebridge-new': { care: 'team' },
      // Not on the list: this one only has an icon
      'homebridge-icon': { i: 'homebridge-icon' },
      'homebridge-config-ui-x': { care: 'team' },
      '../homebridge-outside': {
        check: { ok: true },
      },
    })
    expect(files()).toEqual([
      '@author/homebridge-example.json',
      '@homebridge-plugins/homebridge-new.json',
      'homebridge-reviewed.json',
    ])
    expect(JSON.parse(fs.readFileSync(path.join(folder, '@author/homebridge-example.json'), 'utf8')))
      .toEqual({
        schemaVersion: 1,
        label: 'homebridge',
        message: 'certified',
        color: '#491F59',
      })
  })
})
