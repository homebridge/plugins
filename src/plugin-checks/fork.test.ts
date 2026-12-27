import { Buffer } from 'node:buffer'

import { describe, expect, it } from 'vitest'

import { checkFork } from './fork.js'

const api = 'https://api.github.com/repos'
const original = `${api}/maker/homebridge-lamp`
const target = {
  name: 'homebridge-lamp-plus',
  pluginAlias: 'LampPlus',
  author: 'someone',
  repo: 'homebridge-lamp-plus',
}
const changedCode = {
  files: [
    { filename: 'src/index.ts', changes: 300 },
  ],
}

function file(content: unknown) {
  return {
    content: Buffer.from(JSON.stringify(content)).toString('base64'),
  }
}

/** GitHub with a plugin that is a fork. Anything that is not in `changes` is a normal fork, and null is a 404 */
function run(changes: Record<string, unknown> = {}, plugin = target, renamed: Array<{ from: string, to: string }> = []) {
  const replies: Record<string, unknown> = {
    [`${api}/someone/homebridge-lamp-plus`]: {
      default_branch: 'main',
      parent: {
        full_name: 'maker/homebridge-lamp',
        name: 'homebridge-lamp',
        owner: { login: 'maker' },
        default_branch: 'latest',
      },
    },
    [`${original}/contents/package.json`]: file({ name: 'homebridge-lamp' }),
    [`${original}/contents/config.schema.json`]: file({ pluginAlias: 'Lamp' }),
    [`${original}/compare/latest...someone:main`]: changedCode,
    ...changes,
  }
  return checkFork(plugin, renamed, 'secret', async (url) => {
    const body = replies[url]
    const status = typeof body === 'number'
      ? body
      : (body ? 200 : 404)
    return {
      status,
      json: async () => body,
      text: async () => '',
    }
  })
}

const outcomes = async (result: ReturnType<typeof run>) => Object.fromEntries((await result).map(x => [x.check, x.outcome]))

describe('checkFork', () => {
  it('passes a fork with its own alias and its own code', async () => {
    expect(await outcomes(run())).toEqual({ 'fork-alias': 'pass', 'fork-differs': 'pass' })
  })

  it('finds a fork that still has the alias of the original', async () => {
    const [alias] = await run({}, { ...target, pluginAlias: 'Lamp' })

    expect(alias).toMatchObject({ check: 'fork-alias', outcome: 'problem' })
    expect(alias.message).toContain('[`homebridge-lamp`](https://github.com/maker/homebridge-lamp)')
  })

  it.each([
    ['nothing', []],
    [
      'only a few lines',
      [
        { filename: 'src/index.ts', changes: 19 },
      ],
    ],
    [
      'only files that are not code',
      [
        { filename: 'package-lock.json', changes: 5000 },
        { filename: 'README.md', changes: 200 },
      ],
    ],
  ])('asks a person when %s changed', async (_name, files) => {
    expect(await outcomes(run({
      [`${original}/compare/latest...someone:main`]: { files },
    }))).toMatchObject({ 'fork-differs': 'problem' })
  })

  it('leaves a plugin alone that is not a fork, or that was made from the template', async () => {
    const skipped = { 'fork-alias': 'skipped', 'fork-differs': 'skipped' }
    const plugin = `${api}/someone/homebridge-lamp-plus`

    expect(await outcomes(run({
      [plugin]: { default_branch: 'main' },
    }))).toEqual(skipped)
    expect(await outcomes(run({
      [plugin]: {
        parent: { full_name: 'homebridge/homebridge-plugin-template' },
      },
    }))).toEqual(skipped)
  })

  it('leaves a plugin alone that moved, as that keeps its alias', async () => {
    const skipped = { 'fork-alias': 'skipped', 'fork-differs': 'skipped' }
    const moved = { ...target, pluginAlias: 'Lamp' }

    expect(await outcomes(run({}, { ...moved, name: 'homebridge-lamp' }))).toEqual(skipped)
    expect(await outcomes(run({}, { ...moved, name: '@homebridge-plugins/homebridge-light' }, [
      { from: '@homebridge-plugins/homebridge-lamp', to: '@homebridge-plugins/homebridge-light' },
      { from: 'homebridge-lamp', to: '@homebridge-plugins/homebridge-lamp' },
    ]))).toEqual(skipped)
  })

  it('says so when there is nothing to compare', async () => {
    expect(await outcomes(run({
      [`${original}/contents/config.schema.json`]: null,
      [`${original}/compare/latest...someone:main`]: null,
    }))).toEqual({ 'fork-alias': 'skipped', 'fork-differs': 'skipped' })
  })

  it('does not blame the plugin when GitHub does not answer', async () => {
    expect(await outcomes(run({ [`${original}/contents/package.json`]: 403 }))).toEqual({ 'fork-alias': 'error', 'fork-differs': 'error' })
  })
})
