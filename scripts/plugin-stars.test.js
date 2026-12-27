import { describe, expect, it, vi } from 'vitest'

import { getRepo, getStars, updateStars } from './plugin-stars.js'

const repo = { owner: 'someone', name: 'homebridge-lamp', file: 'package.json' }
function answer(stargazerCount, name) {
  return {
    stargazerCount,
    object: name && {
      text: JSON.stringify({ name }),
    },
  }
}

describe('finding the repo of a plugin', () => {
  it.each([
    [
      'the address from npm',
      { url: 'git+https://github.com/someone/homebridge-lamp.git' },
    ],
    [
      'an ssh address',
      { url: 'git+ssh://git@github.com/someone/homebridge-lamp.git' },
    ],
    ['only text', 'git@github.com:someone/homebridge-lamp'],
    [
      'a link to a page in the repo',
      { url: 'https://github.com/someone/homebridge-lamp#readme' },
    ],
  ])('takes %s', (_, repository) => {
    expect(getRepo(repository)).toEqual(repo)
  })

  it('looks in the folder of the plugin when a repo has more than one package', () => {
    expect(getRepo({ url: 'https://github.com/someone/lamps', directory: './packages/homebridge-lamp/' }).file)
      .toBe('packages/homebridge-lamp/package.json')
    expect(getRepo({ url: 'https://github.com/someone/lamps', directory: 'a" evil' }).file).toBe('package.json')
    expect(getRepo({ url: 'https://github.com/someone/lamps' }, 'packages/homebridge-lamp/').file)
      .toBe('packages/homebridge-lamp/package.json')
  })

  it('has none for another website, or without an address', () => {
    expect(getRepo({ url: 'https://gitlab.com/someone/homebridge-lamp' })).toBeNull()
    expect(getRepo(undefined)).toBeNull()
  })
})

describe('asking for the stars', () => {
  it('only counts them when the repo is of the plugin', async () => {
    const ask = vi.fn().mockResolvedValue({
      data: {
        r0: answer(12, 'homebridge-lamp'),
        r1: answer(595, 'homebridge-original'),
        r2: answer(3),
      },
    })
    expect(await getStars({
      'homebridge-lamp': repo,
      'homebridge-fork': repo,
      'homebridge-no-package': repo,
    }, ask)).toEqual({
      'homebridge-lamp': 12,
      'homebridge-fork': null,
      'homebridge-no-package': null,
    })
  })

  it('knows a repo that is gone from one that GitHub gave no answer for', async () => {
    const ask = async () => ({
      data: { r0: null, r1: null },
      errors: [
        {
          type: 'NOT_FOUND',
          path: ['r0'],
        },
        {
          type: 'SERVICE_UNAVAILABLE',
          path: ['r1'],
        },
      ],
    })
    expect(await getStars({ 'homebridge-gone': repo, 'homebridge-later': repo }, ask)).toEqual({ 'homebridge-gone': null })
  })

  it('goes on with the next group when one fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const repos = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`homebridge-lamp-${i}`, repo]))
    const ask = vi.fn()
      .mockRejectedValueOnce(new Error('HTTP 502'))
      .mockResolvedValueOnce({
        data: {
          r0: answer(4, 'homebridge-lamp-50'),
        },
      })
    expect(await getStars(repos, ask)).toEqual({ 'homebridge-lamp-50': 4 })
  })
})

describe('the new list', () => {
  it('keeps the number of a plugin without an answer today, and no other old ones', () => {
    expect(updateStars(
      {
        'homebridge-later': 7,
        'homebridge-fork': 595,
        'homebridge-left-the-list': 5,
      },
      [
        'homebridge-lamp',
        'homebridge-later',
        'homebridge-fork',
        'homebridge-new',
      ],
      { 'homebridge-lamp': 0, 'homebridge-fork': null },
    )).toEqual({ 'homebridge-lamp': 0, 'homebridge-later': 7 })
  })
})
