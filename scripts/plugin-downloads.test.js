import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { addBundles, describeDownloads, getNpmDownloads, readBundleStatistics, sumBundles } from './plugin-downloads.js'

const TODAY = '2026-12-28'
const READY = '2026-12-25'

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the downloads from npm', () => {
  let asked
  const answer = (change = x => x) => {
    asked = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const [period, list] = url.split('/point/')[1].split('/')
      const [start, end] = period.split(':')
      const names = list.split(',').map(decodeURIComponent)
      asked.push({ start, end, names })
      const one = name => change({
        package: name,
        start,
        end,
        downloads: 10,
      })
      return Response.json(names.length === 1
        ? one(names[0])
        : Object.fromEntries(names.map(name => [
            name,
            one(name),
          ])))
    })
  }

  it('adds up all years of a new plugin, with no day twice or missing', async () => {
    answer()
    const npm = await getNpmDownloads(['homebridge-a', 'homebridge-b'], {}, {}, TODAY)

    expect(npm).toEqual({
      'homebridge-a': { total: 10 * asked.length, until: READY },
      'homebridge-b': { total: 10 * asked.length, until: READY },
    })
    const periods = asked.toSorted((a, b) => a.start.localeCompare(b.start))
    expect(periods[0].start).toBe('2015-01-10')
    expect(periods.at(-1).end).toBe(READY)
    periods.slice(1).forEach(({ start }, i) => {
      expect(Date.parse(start) - Date.parse(periods[i].end)).toBe(24 * 60 * 60 * 1000)
    })
  })

  it('only asks for the new days of a plugin that it knows', async () => {
    answer()
    expect(await getNpmDownloads(['homebridge-a'], {
      'homebridge-a': { total: 500, until: '2026-12-23' },
    }, {}, TODAY)).toEqual({
      'homebridge-a': { total: 510, until: READY },
    })
    expect(asked).toEqual([
      {
        start: '2026-12-24',
        end: READY,
        names: ['homebridge-a'],
      },
    ])
  })

  it('asks nothing when it already ran today', async () => {
    answer()
    const before = {
      'homebridge-a': { total: 500, until: READY },
    }
    expect(await getNpmDownloads(['homebridge-a'], before, {}, TODAY)).toEqual(before)
    expect(asked).toEqual([])
  })

  it('asks for each plugin with a scope alone, from its first day', async () => {
    answer()
    const npm = await getNpmDownloads(
      ['@a/homebridge-x', '@b/homebridge-y', '@c/homebridge-unknown'],
      {},
      { '@a/homebridge-x': '2026-12-01', '@b/homebridge-y': '2026-12-01' },
      TODAY,
    )
    expect(asked.map(x => [x.start, ...x.names])).toEqual([
      ['2026-12-01', '@a/homebridge-x'],
      ['2026-12-01', '@b/homebridge-y'],
    ])
    expect(Object.keys(npm)).toEqual(['@a/homebridge-x', '@b/homebridge-y'])
  })

  it('does not ask for more than 128 plugins at once', async () => {
    answer()
    const plugins = Array.from({ length: 130 }, (_, i) => `homebridge-${i}`)
    const before = Object.fromEntries(plugins.map(x => [
      x,
      { total: 0, until: '2026-12-24' },
    ]))
    expect(Object.keys(await getNpmDownloads(plugins, before, {}, TODAY))).toHaveLength(130)
    expect(asked.map(x => x.names.length)).toEqual([128, 2])
  })

  it('keeps the old total when a part has no answer, or is for a shorter period', async () => {
    const before = {
      'homebridge-a': { total: 500, until: '2025-01-01' },
    }
    for (const change of [
      x => x.end === READY
        ? null
        : x,
      x => ({ ...x, start: x.end }),
    ]) {
      answer(change)
      expect(await getNpmDownloads(['homebridge-a'], before, {}, TODAY)).toEqual(before)
      expect(asked).toHaveLength(2)
      expect(await getNpmDownloads(['homebridge-a'], {}, {}, TODAY)).toEqual({})
    }
  })
})

describe('the downloads of the bundles', () => {
  const file = (created, downloadCount) => ({ created, downloadCount, size: 1 })

  it('adds up all versions in all releases, and counts a file that is in two of them once', () => {
    expect(sumBundles([
      {
        'homebridge-a': {
          downloadCount: 0,
          versions: {
            '1.0.0': file('2024', 100),
            '1.1.0': file('2025', 5),
          },
        },
      },
      {
        'homebridge-a': {
          downloadCount: 0,
          versions: {
            '1.0.0': file('2024', 90),
          },
        },
      },
      {
        'homebridge-a': {
          downloadCount: 0,
          versions: {
            '1.0.0': file('2026', 7),
          },
        },
      },
    ])).toEqual({ 'homebridge-a': 112 })
  })

  it('does not count the first total as downloads of one day', () => {
    expect(addBundles(undefined, 900, TODAY)).toEqual({ total: 900, seen: 900, days: {} })
    expect(addBundles(undefined, undefined, TODAY)).toBeUndefined()
  })

  it('keeps what was added on each of the last 7 days', () => {
    expect(addBundles({
      total: 900,
      seen: 900,
      days: { '2026-12-21': 1, '2026-12-22': 2, [TODAY]: 3 },
    }, 910, TODAY)).toEqual({
      total: 910,
      seen: 910,
      days: { '2026-12-22': 2, [TODAY]: 13 },
    })
  })

  it('keeps the total when an old release is removed', () => {
    const removed = addBundles({ total: 900, seen: 900, days: {} }, 50, TODAY)
    expect(removed).toEqual({ total: 900, seen: 50, days: {} })
    expect(addBundles(removed, 60, '2026-12-29')).toEqual({
      total: 910,
      seen: 60,
      days: { '2026-12-29': 10 },
    })
  })

  it('reads the releases with bundles, and fails when one has no statistics', async () => {
    const stats = { name: 'download-statistics.json', browser_download_url: 'https://x/stats.json' }
    const bundle = { name: 'homebridge-a-1.0.0.tar.gz' }
    const releases = [
      {
        tag_name: 'bundles-a',
        assets: [bundle, stats],
      },
      { tag_name: 'other', assets: [] },
    ]
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockImplementation(async url => Response.json(new URL(url).hostname === 'api.github.com'
        ? releases
        : { url }))

    expect(await readBundleStatistics('t')).toHaveLength(1)
    // The token is only for GitHub itself
    expect(fetch.mock.calls[1][0]).toMatch(/^https:\/\/x\/stats\.json\?nonce=\d+$/)
    expect(fetch.mock.calls[1][1].headers).toBeUndefined()

    releases.push({
      tag_name: 'bundles-b',
      assets: [bundle],
    })
    await expect(readBundleStatistics('t')).rejects.toThrow('bundles-b has no download-statistics.json')
  })
})

describe('the numbers for the Homebridge UI', () => {
  it('gives npm and bundles together, and the week of the bundles', () => {
    expect(describeDownloads({
      npm: { total: 1000, until: READY },
      bundles: {
        total: 500,
        seen: 500,
        days: { '2026-12-27': 4, [TODAY]: 3 },
      },
    })).toEqual({ downloads: 1500, bundleWeek: 7 })
    expect(describeDownloads({
      npm: { total: 0, until: READY },
    })).toEqual({ downloads: 0 })
  })

  it('gives no total when npm gave none', () => {
    expect(describeDownloads({
      bundles: { total: 500, seen: 500, days: {} },
    })).toEqual({})
    expect(describeDownloads(undefined)).toEqual({})
  })
})
