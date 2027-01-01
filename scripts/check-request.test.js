import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SHIELDS } from './badges.js'
import { authorize, buildComment, confirm, findReason, findReport, readCommand, readFork, report, start, wantsCheck } from './check-request.js'
import { readProgram } from './plugin-records.js'

const BODY = '### Plugin Name\n\nhomebridge-example\n\n### Based On Another Plugin (Optional)\n\nhomebridge-original\n\n### What Is Different (Optional)\n\nAdds fans'
// What was saved about the plugin
const NEW = {
  version: '1.2.0',
  open: ['code-review'],
}
const CERTIFIED = { version: '1.2.0', codeRead: '1.2.0', open: [] }

function bot(body) {
  return {
    user: { login: 'github-actions[bot]' },
    body,
  }
}

function makeReport(change = {}) {
  return {
    plugin: 'homebridge-example',
    version: '1.2.0',
    date: '2026-12-27T10:00:00.000Z',
    result: 'passed',
    mustFix: [],
    needsPerson: [],
    ...change,
  }
}

function setUp({ state = 'open', labels = ['request-certified'], label, action = 'opened', comment, comments = [], permission = 'read', body = BODY } = {}) {
  const calls = []
  const record = name => vi.fn(async (options) => {
    calls.push([name, options.body ?? options.name ?? options.labels ?? options.state ?? options.content])
  })
  const github = {
    paginate: async () => comments,
    rest: {
      issues: {
        listComments: null,
        createComment: record('comment'),
        removeLabel: record('remove'),
        addLabels: record('add'),
        update: record('state'),
      },
      reactions: {
        createForIssueComment: record('react'),
      },
      repos: {
        getCollaboratorPermissionLevel: async () => ({
          data: { permission },
        }),
      },
    },
  }
  const outputs = {}
  const core = {
    setOutput: (name, value) => (outputs[name] = value),
    setFailed: vi.fn(),
    warning: vi.fn(),
  }
  const context = {
    repo: { owner: 'homebridge', repo: 'plugins' },
    issue: { number: 12 },
    payload: {
      action,
      comment,
      label: label && { name: label },
      sender: { login: 'someone' },
      issue: {
        body,
        state,
        user: { login: 'author' },
        labels: labels.map(name => ({ name })),
      },
    },
  }
  return {
    github,
    context,
    core,
    calls,
    outputs,
    said: () => calls.filter(x => x[0] === 'comment').map(x => x[1]).join('\n'),
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the comment with the result', () => {
  it('can be read back', () => {
    const saved = makeReport({
      result: 'needs-person',
      needsPerson: [
        {
          check: 'no-secret-files',
          where: ['a-->b.js'],
          message: 'long',
        },
      ],
    })
    const comment = buildComment(saved, 'text', {
      entry: NEW,
      fork: { forkOf: 'homebridge-original' },
    })
    expect(findReport([
      bot(comment),
    ])).toEqual({
      ...saved,
      needsPerson: [
        {
          check: 'no-secret-files',
          where: ['a-->b.js'],
        },
      ],
      forkOf: 'homebridge-original',
    })
  })

  it('keeps the places of a hint for the review of the code, and changes nothing else for it', () => {
    const hints = [
      {
        check: 'stable-accessory-id',
        where: ['dist/platform.js:12'],
        message: 'long',
      },
    ]
    const [without, withHint] = [
      makeReport(),
      makeReport({ hints }),
    ].map(x => buildComment(x, '', { entry: NEW }))

    expect(findReport([
      bot(withHint),
    ])).toEqual({
      ...makeReport(),
      hints: [
        {
          check: 'stable-accessory-id',
          where: ['dist/platform.js:12'],
        },
      ],
    })
    expect(withHint.split('\n').slice(1)).toEqual(without.split('\n').slice(1))
  })

  it('does not take a result that a plugin wrote in its own output', () => {
    const fake = buildComment(makeReport(), '', { entry: NEW })
    const real = buildComment(makeReport({ result: 'failed' }), fake, { entry: NEW })
    expect(findReport([
      bot(real),
    ]).result).toBe('failed')
    expect(findReport([
      bot(`Some other comment\n${fake}`),
    ])).toBeNull()
    expect(findReport([
      {
        user: { login: 'author' },
        body: fake,
      },
    ])).toBeNull()
  })

  it('keeps the number of the checks', () => {
    const comment = buildComment(makeReport({ checks: 2 }), '', { entry: NEW })
    expect(findReport([
      bot(comment),
    ]).checks).toBe(2)
  })

  it('uses the latest result', () => {
    const comments = ['passed', 'failed'].map(result => bot(buildComment(makeReport({ result }), '', { entry: NEW })))
    expect(findReport(comments).result).toBe('failed')
  })

  it.each([
    ['passed', NEW],
    ['passed', CERTIFIED],
    ['needs-person', NEW],
    ['failed', NEW],
  ])('gives the author the badge with the result `%s`, also before the plugin is certified', (result, entry) => {
    const text = buildComment(makeReport({ result }), '', { entry })
    expect(text).toContain('[![certified-by-homebridge]')
    expect(text).toContain('It is orange while something is still open, and turns green by itself')
  })

  it('shows the shield that the plugin has in the Homebridge UI', () => {
    const title = (report, options) => buildComment(makeReport(report), '', options).split('\n')[1]
    expect(title({}, { entry: CERTIFIED })).toBe(`## ${SHIELDS.certified} \`homebridge-example\``)
    // The checks passed, but nobody has read the code yet
    expect(title({}, { entry: NEW })).toBe(`## ${SHIELDS.awaiting} \`homebridge-example\``)
    expect(title({}, { entry: CERTIFIED, saved: false })).toContain(SHIELDS.awaiting)
    expect(title({ result: 'unfinished' }, {})).toContain(SHIELDS.awaiting)
  })

  it('only uses pictures that exist, and no emoji', () => {
    const text = [
      buildComment(makeReport(), '', { entry: NEW }),
      ...[
        'src/plugin-checks/levels.ts',
        'src/plugin-checks/runtime-failure.ts',
        'scripts/check-request.js',
        '.github/ISSUE_TEMPLATE/1_check-request.yml',
      ].map(x => fs.readFileSync(path.join(import.meta.dirname, '..', x), 'utf8')),
    ].join('\n')
    const files = [
      ...text.matchAll(/assets\/shields\/([\w-]+\.svg)|\$\{SHIELDS\}\/([\w-]+\.svg)/g),
    ].map(x => x[1] ?? x[2])
    expect(files.length).toBeGreaterThan(4)
    expect(files.filter(x => !fs.existsSync(path.join(import.meta.dirname, '../assets/shields', x)))).toEqual([])
    expect(text).not.toMatch(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF\u23F3]/u)
  })

  it('gives no badge when there is no result', () => {
    expect(buildComment(makeReport({ result: 'unfinished' }), '', { entry: NEW })).not.toContain('[![certified-by-homebridge]')
  })

  it('refuses a result with something strange in it', () => {
    const kept = Buffer.from(JSON.stringify(makeReport({ forkOf: '<b>' }))).toString('base64')
    expect(() => findReport([
      bot(`<!-- plugin-check ${kept} -->`),
    ])).toThrow()
  })

  it('fits in a comment, and always says what to do next', () => {
    const comment = buildComment(makeReport({ result: 'failed' }), 'x'.repeat(100_000), { entry: NEW })
    expect(comment.length).toBeLessThan(65_536)
    expect(comment).toMatch(/comment `\/check`/)
  })
})

describe('the answers of the author', () => {
  it('reads what a plugin is based on', () => {
    expect(readFork(BODY)).toEqual({ forkOf: 'homebridge-original', forkNote: 'Adds fans' })
    expect(readFork('### Plugin Name\n\nhomebridge-x\n\n### Based On Another Plugin (Optional)\n\n_No response_')).toEqual({})
  })

  it('takes the reason of a hold from the person who used the label', () => {
    const comments = [
      {
        user: { login: 'someone' },
        body: 'Reason: it deletes accessories',
      },
      {
        user: { login: 'author' },
        body: 'Reason: nothing is wrong',
      },
      {
        user: { login: 'someone' },
        body: 'thanks',
      },
    ]
    expect(findReason(comments, 'someone')).toBe('it deletes accessories')
    expect(findReason([], 'someone')).toMatch(/looking at a problem/)
  })
})

describe('starting the checks', () => {
  const npm = maintainer => vi.stubGlobal('fetch', async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      maintainers: [
        { name: maintainer },
      ],
    }),
  }))

  it('starts for the developer of the plugin', async () => {
    npm('author')
    const x = setUp({
      comment: {
        id: 1,
        user: { type: 'User' },
        body: 'Fixed it\r\n/check\r\n',
      },
    })
    await start(x)
    expect(x.outputs).toEqual({ run: 'true', plugin: 'homebridge-example' })
    expect(x.calls).toEqual([
      ['react', 'eyes'],
      ['remove', 'awaiting-friendly-look'],
      ['remove', 'awaiting-changes'],
      [
        'add',
        ['pending'],
      ],
    ])
  })

  it.each([
    ['homebridge-omnilogic-pool', '@homebridge-plugins/homebridge-omnilogic-pool'],
    ['homebridge-eufy-security', '@homebridge-plugins/homebridge-eufy'],
    ['@homebridge-plugins/homebridge-govee', '@homebridge-plugins/homebridge-govee'],
  ])('checks a plugin that moved under its newest name: %s', async (name, newest) => {
    npm('author')
    const x = setUp({
      body: BODY.replace('homebridge-example', name),
    })
    await start(x)
    expect(x.outputs).toEqual({ run: 'true', plugin: newest })
  })

  it.each([
    [
      'an error',
      async () => new Response('', { status: 503 }),
    ],
    [
      'no answer',
      async () => {
        throw new Error('timeout')
      },
    ],
  ])('does not ask for changes when npm gives %s', async (_, answer) => {
    vi.stubGlobal('fetch', answer)
    const x = setUp()
    await start(x)
    expect(x.outputs.run).toBe('false')
    expect(x.said()).toContain('please try again later')
    expect(x.calls).toContainEqual([
      'add',
      ['pending'],
    ])
  })

  describe('on a closed request', () => {
    const check = login => ({
      id: 1,
      user: { type: 'User', login },
      body: '/check',
    })
    beforeEach(() => npm('author'))

    it.each([
      ['its developer', 'author', 'read'],
      ['the team', 'someone', 'write'],
    ])('opens it again for %s, as the plugin left the program', async (_, login, permission) => {
      const x = setUp({
        state: 'closed',
        comment: check(login),
        permission,
      })
      await start(x)
      expect(x.outputs.run).toBe('true')
      expect(x.calls[0]).toEqual(['state', 'open'])
    })

    it('does nothing for anyone else', async () => {
      const x = setUp({
        state: 'closed',
        comment: check('stranger'),
      })
      await start(x)
      expect(x.outputs.run).toBe('false')
      expect(x.calls).toEqual([])
    })

    it('leaves it closed when the plugin is still in the program', async () => {
      const program = Object.keys(readProgram())
      const x = setUp({
        state: 'closed',
        comment: check('stranger'),
        body: `### Plugin Name\n\n${program[0]}`,
      })
      await start(x)
      expect(x.outputs.run).toBe('true')
      expect(x.calls.filter(([name]) => name === 'state')).toEqual([])
    })
  })

  it('moves an old verification request, which has the same field for the name', async () => {
    npm('author')
    const x = setUp({
      action: 'labeled',
      label: 'request-certified',
      labels: ['request-verification', 'request-certified', 'awaiting-friendly-look'],
      body: '### Plugin Name\n\nhomebridge-example\n\n### Link To GitHub Repo\n\nhttps://github.com/author/homebridge-example',
    })
    await start(x)
    expect(x.outputs).toEqual({ run: 'true', plugin: 'homebridge-example' })
    expect(x.calls.slice(0, 2)).toEqual([
      ['remove', 'request-verification'],
      ['remove', 'awaiting-friendly-look'],
    ])
    expect(x.said()).toMatch(/has moved to the new checks.*\n\nThe checks are running now/)
  })

  it('moves an old verification request when someone writes `/check` on it', async () => {
    npm('author')
    const x = setUp({
      labels: ['request-verification', 'awaiting-changes'],
      comment: {
        id: 1,
        user: { type: 'User' },
        body: '/check',
      },
    })
    await start(x)
    expect(x.outputs.run).toBe('true')
    expect(x.calls.slice(0, 2)).toEqual([
      [
        'add',
        ['request-certified'],
      ],
      ['remove', 'request-verification'],
    ])
    expect(x.said()).toContain('has moved to the new checks')
  })

  it('leaves an old verification request alone for any other comment', async () => {
    const x = setUp({
      labels: ['request-verification'],
      comment: {
        user: { type: 'User', login: 'author' },
        body: 'Any news?',
      },
    })
    await start(x)
    expect(x.calls).toEqual([])
  })

  it('explains it when `/check` of the author is in a longer line', async () => {
    const x = setUp({
      comment: {
        user: { type: 'User', login: 'author' },
        body: 'Fixed, /check please',
      },
    })
    await start(x)
    expect(x.outputs.run).toBe('false')
    expect(x.said()).toContain('has **not** started')
    expect(x.calls).toHaveLength(1)
  })

  it('lets the team start the checks for someone who could not be confirmed', async () => {
    npm('another')
    const x = setUp({
      comment: {
        id: 1,
        user: { type: 'User', login: 'helper' },
        body: '/check',
      },
    })
    x.github.rest.repos.getCollaboratorPermissionLevel = async ({ username }) => ({
      data: {
        permission: username === 'helper'
          ? 'write'
          : 'read',
      },
    })
    await start(x)
    expect(x.outputs.run).toBe('true')
  })

  it.each([
    ['/check', 'check'],
    ['`/check`', 'check'],
    ['Fixed it\r\n  /check\r\n', 'check'],
    ['I ran `/check` twice', 'unclear'],
    ['> comment `/check` on a line by itself\n\nThanks!', null],
    ['> /check', null],
    ['See https://example.com/check and src/check/index.js, or /check-all', null],
  ])('reads %j as %s', (body, command) => {
    expect(readCommand(body)).toBe(command)
  })

  it.each([
    ['/check', 'author', true, false],
    [
      'The icon is new, please run /check again',
      'author',
      false,
      true,
    ],
    [
      'The icon is new, please run /check again',
      'helper',
      false,
      false,
    ],
    [
      'The icon is new',
      'author',
      false,
      false,
    ],
  ])('answers %j of %s on an icon request', async (body, login, wanted, explained) => {
    const x = setUp({
      labels: ['request-icon'],
      comment: {
        user: { login, type: 'User' },
        body,
      },
    })
    expect(await wantsCheck(x)).toBe(wanted)
    expect(x.said().includes('has **not** started')).toBe(explained)
  })

  it('uses the same answer in the workflow for icons', () => {
    const workflow = fs.readFileSync(path.join(import.meta.dirname, '../.github/workflows/icon-request-check.yml'), 'utf8')
    expect(workflow).toContain('await wantsCheck({ github, context })')
  })

  it('does not say that the checks of an old request are running when they did not start', async () => {
    npm('another')
    const x = setUp({
      action: 'labeled',
      label: 'request-certified',
      labels: ['request-verification', 'request-certified', 'awaiting-friendly-look'],
    })
    await start(x)
    expect(x.outputs.run).toBe('false')
    expect(x.calls.map(([name]) => name)).toEqual([
      'remove',
      'remove',
      'remove',
      'comment',
      'add',
    ])
    expect(x.said()).toMatch(/has moved to the new checks.*\n\nThe checks did not start/)
    expect(x.said()).not.toContain('running now')
  })

  it.each([
    [
      'the main developer',
      'Author',
      'true',
    ],
    [
      'someone with fewer commits',
      'another',
      'false',
    ],
  ])('looks at the commits when the members of an organization are hidden: %s', async (_, login, run) => {
    vi.stubGlobal('fetch', async url => new URL(url).hostname === 'registry.npmjs.org'
      ? Response.json({
          repository: { url: 'git+https://github.com/Some-Org/homebridge-example.git' },
          maintainers: [
            { name: 'publisher' },
          ],
        })
      : url === 'https://api.github.com/repos/some-org/homebridge-example/contributors?per_page=10'
        ? Response.json([
            { login: 'helper[bot]', type: 'Bot' },
            { login, type: 'User' },
            { login: 'author', type: 'User' },
          ])
        : new Response(null, { status: 404 }))
    const x = setUp()
    await start(x)
    expect(x.outputs.run).toBe(run)
  })

  it('finds the developer when the repository moved to another owner', async () => {
    vi.stubGlobal('fetch', async (url, { redirect } = {}) => new URL(url).hostname === 'registry.npmjs.org'
      ? Response.json({
          repository: { url: 'git+https://github.com/Old-Name/homebridge-example.git' },
        })
      : url.includes('/contributors') && redirect === 'follow'
        ? Response.json([
            { login: 'Author', type: 'User' },
          ])
        : new Response(null, { status: 301 }))
    const x = setUp()
    await start(x)
    expect(x.outputs.run).toBe('true')
  })

  it('does not say that a new request has moved', async () => {
    npm('author')
    const x = setUp()
    await start(x)
    expect(x.outputs.run).toBe('true')
    expect(x.said()).toBe('')
  })

  it('tells someone else why nothing happens', async () => {
    npm('another')
    const x = setUp()
    await start(x)
    expect(x.outputs.run).toBe('false')
    expect(x.said()).toContain('Only the developer of a plugin')
    expect(x.calls).toContainEqual(['remove', 'pending'])
    expect(x.calls).toContainEqual([
      'add',
      ['awaiting-changes'],
    ])
  })

  it.each([
    [
      'another request',
      {
        labels: ['request-icon'],
      },
    ],
    [
      'a bot',
      {
        comment: {
          user: { type: 'Bot' },
          body: '/check',
        },
      },
    ],
    [
      'a comment that only mentions it',
      {
        comment: {
          user: { type: 'User' },
          body: 'I will use `/check` later',
        },
      },
    ],
  ])('does nothing for %s', async (_, options) => {
    const x = setUp(options)
    await start(x)
    expect(x.outputs.run).toBe('false')
    expect(x.calls).toEqual([])
  })
})

describe('showing the result', () => {
  const run = async (result) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'check-request-'))
    if (result) {
      fs.writeFileSync(path.join(folder, 'levels.json'), JSON.stringify(result))
      fs.writeFileSync(path.join(folder, 'report.md'), 'text')
    }
    const x = setUp()
    await report(x, folder, 'homebridge-example')
    return x
  }

  it.each([
    ['passed', 'awaiting-friendly-look'],
    ['needs-person', 'awaiting-friendly-look'],
    ['failed', 'awaiting-changes'],
    ['unfinished', undefined],
  ])('uses the right label for %s', async (result, label) => {
    const { calls } = await run(makeReport({ result }))
    expect(calls.find(x => x[0] === 'add')?.[1][0]).toBe(label)
  })

  it('says it when the plugin moved to another name after the request, and only then', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'check-request-'))
    const plugin = '@homebridge-plugins/homebridge-omnilogic-pool'
    fs.writeFileSync(path.join(folder, 'levels.json'), JSON.stringify(makeReport({ plugin })))
    fs.writeFileSync(path.join(folder, 'report.md'), 'text')
    const show = async (name) => {
      const x = setUp({
        body: BODY.replace('homebridge-example', name),
      })
      await report(x, folder, plugin)
      return x.said()
    }
    const said = await show('homebridge-omnilogic-pool')
    expect(said).toContain('The name in this request is `homebridge-omnilogic-pool`. That plugin has moved')
    expect(findReport([
      bot(said),
    ]).plugin).toBe(plugin)
    expect(await show(plugin)).not.toContain('has moved')
    // The text of the request was changed during the checks
    expect(await show('homebridge-other')).not.toContain('has moved')
  })

  it('asks for every point, also a small one', async () => {
    const x = await run(makeReport({
      result: 'failed',
      mustFix: [
        { check: 'licence' },
      ],
    }))
    expect(x.said()).toContain('Fix the points under "Must be fixed". A certified plugin has none of these.')
    // The request can be closed, when the plugin was certified before
    expect(x.calls).toContainEqual(['state', 'open'])
  })

  it('says that a person looks at a new plugin, and not that it is certified', () => {
    const text = buildComment(makeReport(), '', { entry: NEW })
    expect(text).toContain('not certified yet')
    expect(text).toContain('step 1 of 2')
    expect(text).toContain('Step 2: [a friendly look at your code]')
  })

  it('says that a friendly look follows, also when a person has to look or something must be fixed', () => {
    const person = makeReport({
      result: 'needs-person',
      needsPerson: [
        { check: 'no-dynamic-code' },
      ],
    })
    expect(buildComment(person, '', { entry: NEW })).toContain('Step 2: [a friendly look at your code]')
    expect(buildComment(person, '', { entry: CERTIFIED })).not.toContain('friendly look')
    const failed = makeReport({
      result: 'failed',
      mustFix: [
        { check: 'licence' },
      ],
    })
    expect(buildComment(failed, '', { entry: NEW })).toContain('step 2 is [a friendly look at your code](https://developers.homebridge.io/#/certification/get-certified#')
    expect(buildComment(failed, '', { entry: CERTIFIED })).not.toContain('friendly look')
    // A new rule can be why a plugin that passed before does not pass now
    expect(buildComment(failed, '', { entry: CERTIFIED })).toContain('/wiki/Certified-Program-Updates')
    expect(buildComment(failed, '', { entry: NEW })).not.toContain('Certified-Program-Updates')
  })

  it('does not say that a version is certified when the plugin is on hold, or when it was not saved', () => {
    const held = buildComment(makeReport(), '', {
      entry: {
        ...CERTIFIED,
        hold: { reason: 'It deletes accessories' },
        open: ['on-hold'],
      },
    })
    expect(held).toContain('still on hold:\n\n> It deletes accessories')
    expect(held).not.toContain('is certified')
    const lost = buildComment(makeReport(), '', { entry: CERTIFIED, saved: false })
    expect(lost).toContain('could not be saved')
    expect(lost).not.toContain('is certified')
  })

  describe('with what was saved', () => {
    const before = process.cwd()
    let folder
    beforeEach(() => {
      folder = fs.mkdtempSync(path.join(os.tmpdir(), 'check-request-saved-'))
      process.chdir(folder)
    })
    afterEach(() => process.chdir(before))
    const show = async (entry, saved = true) => {
      fs.writeFileSync('levels.json', JSON.stringify(makeReport()))
      fs.writeFileSync('report.md', 'text')
      fs.writeFileSync('certified-program.json', JSON.stringify({ 'homebridge-example': entry }))
      const x = setUp()
      await report(x, folder, 'homebridge-example', saved)
      return x
    }

    it.each([
      [true, true],
      [false, false],
    ])('closes the request of a certified plugin, when it was saved: %s', async (saved, closed) => {
      const x = await show(CERTIFIED, saved)
      expect(x.calls.some(([name, state]) => name === 'state' && state === 'closed')).toBe(closed)
    })

    it('keeps `pending` when a result was not saved, so the team sees it', async () => {
      const x = await show(CERTIFIED, false)
      expect(x.said()).toContain('could not be saved')
      expect(x.calls.filter(([name]) => name !== 'comment')).toEqual([])
    })

    it('leaves a request closed that was closed during the checks', async () => {
      const x = await show(undefined)
      expect(x.calls).toEqual([
        ['remove', 'pending'],
      ])
    })

    it('asks the team to look when a plugin on hold passed', async () => {
      const x = await show({
        ...CERTIFIED,
        hold: { reason: 'It deletes accessories' },
        open: ['on-hold'],
      })
      expect(x.said()).toContain('still on hold')
      expect(x.calls).toContainEqual([
        'add',
        ['awaiting-friendly-look'],
      ])
    })

    it('does not say certified when the code has a problem, until a newer version was read', async () => {
      const problem = version => ({
        ...NEW,
        codeProblem: { version },
      })
      expect((await show(problem('1.2.0'))).said()).toContain('**not certified yet**')
      const next = (await show(problem('1.1.0'))).said()
      expect(next).toContain('Step 2: [a friendly look at your code]')
      expect(next).not.toContain('is certified')
    })

    it('asks the developer to act when the code of this version has a problem, and keeps the request open', async () => {
      const entry = {
        ...NEW,
        codeProblem: { version: '1.2.0' },
      }
      const x = await show(entry)
      expect(x.said()).toContain('publish a new version to npm, and comment `/check` on a line by itself')
      expect(x.calls.filter(([name]) => name !== 'comment')).toEqual([
        ['remove', 'pending'],
        ['remove', 'awaiting-friendly-look'],
        [
          'add',
          ['awaiting-changes'],
        ],
        ['state', 'open'],
      ])
      // When it is also on hold, the team has to look first
      const held = await show({
        ...entry,
        hold: { reason: 'It deletes accessories' },
      })
      expect(held.calls).toContainEqual([
        'add',
        ['awaiting-friendly-look'],
      ])
    })
  })

  it('says so when there is no result, or one of another plugin', async () => {
    expect((await run()).said()).toContain('did not finish')
    expect((await run(makeReport({ plugin: 'homebridge-other' }))).said()).toContain('did not finish')
  })
})

describe('the labels of the team', () => {
  const comments = [
    bot(buildComment(makeReport(), '', { entry: NEW })),
  ]
  const ready = {
    label: 'certified-approved',
    action: 'labeled',
    labels: ['request-certified', 'awaiting-friendly-look'],
    comments,
  }

  it('approves what the latest comment says', async () => {
    const x = setUp({ ...ready, permission: 'write' })
    await authorize(x)
    expect(x.outputs).toMatchObject({ command: 'approve', plugin: 'homebridge-example' })
    expect(JSON.parse(x.outputs.report).version).toBe('1.2.0')
  })

  it('refuses people who are not in the team', async () => {
    const x = setUp({ ...ready, permission: 'triage' })
    await authorize(x)
    expect(x.outputs.command).toBe('')
    expect(x.core.setFailed).toHaveBeenCalled()
    expect(x.calls).toContainEqual(['remove', 'certified-approved'])
  })

  it('refuses while a new check is running, or after a problem', async () => {
    const x = setUp({
      ...ready,
      labels: ['request-certified'],
      permission: 'write',
    })
    await authorize(x)
    expect(x.outputs.command).toBe('')
    expect(x.said()).toContain('awaiting-friendly-look')
  })

  it.each([
    ['labeled', 'hold'],
    ['unlabeled', 'unhold'],
  ])('a hold: %s means %s', async (action, command) => {
    const x = setUp({ label: 'plugin-on-hold', action, permission: 'admin' })
    await authorize(x)
    expect(x.outputs).toMatchObject({ command, plugin: 'homebridge-example' })
  })

  it('puts the plugin on hold that was checked, also when the request was changed later', async () => {
    const x = setUp({
      label: 'plugin-on-hold',
      action: 'labeled',
      permission: 'write',
      comments,
      body: '### Plugin Name\n\nhomebridge-other',
    })
    await authorize(x)
    expect(x.outputs.plugin).toBe('homebridge-example')
  })

  it('puts a plugin on hold under its newest name when it was not checked yet', async () => {
    const x = setUp({
      label: 'plugin-on-hold',
      action: 'labeled',
      permission: 'write',
      body: BODY.replace('homebridge-example', 'homebridge-omnilogic-pool'),
    })
    await authorize(x)
    expect(x.outputs.plugin).toBe('@homebridge-plugins/homebridge-omnilogic-pool')
  })

  it('closes the request after an approval, and not when it failed', async () => {
    const good = setUp(ready)
    await confirm(good, 'approve', {
      ok: true,
      plugin: 'homebridge-example',
      version: '1.2.0',
      added: true,
    })
    expect(good.said()).toContain('is now **Certified by Homebridge**')
    expect(good.said().match(/\[!\[certified-by-homebridge\]/g)).toHaveLength(6)
    // We send no message about new versions, so do not promise one
    expect(good.said()).not.toMatch(/hear from us|let you know/)
    expect(good.calls.at(-1)).toEqual(['state', 'closed'])

    const bad = setUp(ready)
    await confirm(bad, 'approve', null)
    expect(bad.said()).toContain('could not be saved')
    expect(bad.calls.some(x => x[0] === 'state')).toBe(false)
  })
})
