import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { badgeMarkdown, describeBadge, writeBadges } from './badges.js'

describe('the text of a badge', () => {
  it.each([
    [
      'certified plugin',
      'certified',
      { open: [] },
    ],
    [
      'awaiting certification',
      'applied',
      {
        open: ['licence'],
      },
    ],
    [
      'awaiting certification',
      'applied',
      {
        open: ['on-hold'],
        hold: 'It breaks Homebridge.',
      },
    ],
  ])('says "%s", in the colour of the shield "%s", for %j', (message, shield, plugin) => {
    const svg = fs.readFileSync(path.join(import.meta.dirname, `../assets/shields/${shield}.svg`), 'utf8')
    const badge = describeBadge(plugin)
    expect(badge.message).toBe(message)
    expect(svg).toContain(`fill="${badge.color}"`)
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

  it('writes one for each plugin in the program, and removes old ones', () => {
    fs.mkdirSync(path.join(folder, '@old'))
    fs.writeFileSync(path.join(folder, '@old/homebridge-gone.json'), '{}')
    writeBadges(folder, {
      '@author/homebridge-example': { open: [] },
      'homebridge-applied': {
        open: ['first-check'],
      },
      // Not in the program: this one only has an icon
      'homebridge-icon': { i: 'homebridge-icon' },
      'homebridge-config-ui-x': { care: 'team' },
      '../homebridge-outside': { open: [] },
    })
    expect(files()).toEqual([
      '@author/homebridge-example.json',
      'homebridge-applied.json',
    ])
    expect(JSON.parse(fs.readFileSync(path.join(folder, '@author/homebridge-example.json'), 'utf8')))
      .toEqual({
        schemaVersion: 1,
        label: 'homebridge',
        message: 'certified plugin',
        color: '#4caf50',
      })
  })
})
