import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { askNpm } from './ask-npm.js'

const names = Array.from({ length: 30 }, (_, i) => `homebridge-${i}`)
const refuse = headers => new Response('', { status: 429, headers })

function answer(url) {
  const name = decodeURIComponent(url.split('/').at(-1))
  return Response.json({
    'dist-tags': { latest: '1.2.0', beta: '1.3.0-beta.0' },
    'versions': {
      '1.2.0': { name, version: '1.2.0' },
      '1.3.0-beta.0': { name, version: '1.3.0-beta.0' },
    },
  })
}

describe('askNpm', () => {
  const wait = vi.fn(async () => {})
  const ask = () => askNpm(names, x => x.version, { wait })

  beforeEach(() => {
    wait.mockClear()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('gives the newest version, and only uses an address that npm has in its cache', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => answer(url))

    expect(await askNpm(['@scope/homebridge-x'], x => `${x.name} ${x.version}`)).toEqual({
      '@scope/homebridge-x': '@scope/homebridge-x 1.2.0',
    })
    expect(fetch.mock.calls[0][0]).toBe('https://registry.npmjs.org/%40scope%2Fhomebridge-x')
  })

  it('says which plugins npm does not have, and not which ones got no answer', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const status = { 'homebridge-1': 404, 'homebridge-2': 503 }[url.split('/').at(-1)]
      return status
        ? new Response('', { status })
        : answer(url)
    })
    const missing = []
    const found = await askNpm(names, x => x.version, {
      wait,
      onMissing: x => missing.push(x),
    })
    expect(missing).toEqual(['homebridge-1'])
    expect(Object.keys(found)).toHaveLength(28)
  })

  it('waits when npm wants fewer requests, and then asks again', async () => {
    let requests = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      requests += 1
      return requests > 10 && wait.mock.calls.length === 0
        ? refuse()
        : answer(url)
    })

    expect(Object.keys(await ask()).toSorted()).toEqual(names.toSorted())
    expect(wait.mock.calls).toEqual([
      [30_000],
    ])
  })

  it('waits as long as npm says', async () => {
    const times = ['5', '393']
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => wait.mock.calls.length < times.length
      ? refuse({ 'retry-after': times[wait.mock.calls.length] })
      : answer(url))

    expect(Object.keys(await ask())).toHaveLength(names.length)
    expect(wait.mock.calls).toEqual([
      [5000],
      [393_000],
    ])
  })

  it('stops after 8 minutes of waiting', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => refuse())

    expect(await ask()).toEqual({})
    expect(wait).toHaveBeenCalledTimes(16)
  })

  it('leaves out a plugin that npm does not know', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => url.endsWith('/homebridge-3')
      ? new Response('', { status: 404 })
      : answer(url))

    const answers = await ask()
    expect(answers).not.toHaveProperty('homebridge-3')
    expect(Object.keys(answers)).toHaveLength(names.length - 1)
    expect(wait).not.toHaveBeenCalled()
  })
})
