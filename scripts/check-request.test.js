import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { authorize, buildComment, confirm, findReason, findReport, readCommand, readFork, report, start } from './check-request.js'

const BODY = '### Plugin Name\n\nhomebridge-example\n\n### Based On Another Plugin (Optional)\n\nhomebridge-original\n\n### What Is Different (Optional)\n\nAdds fans'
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
    warnings: [],
    ...change,
  }
}

function setUp({ labels = ['request-certified'], label, action = 'opened', comment, comments = [], permission = 'read', body = BODY } = {}) {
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
      listed: false,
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

  it('does not take a result that a plugin wrote in its own output', () => {
    const fake = buildComment(makeReport(), '', { listed: false })
    const real = buildComment(makeReport({ result: 'failed' }), fake, { listed: false })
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
    const comment = buildComment(makeReport({ checks: 2 }), '', { listed: false })
    expect(findReport([
      bot(comment),
    ]).checks).toBe(2)
  })

  it('uses the latest result', () => {
    const comments = ['passed', 'failed'].map(result => bot(buildComment(makeReport({ result }), '', { listed: false })))
    expect(findReport(comments).result).toBe('failed')
  })

  it('shows the badge when a plugin on the list passed, and not before that', () => {
    const badge = '[![certified-by-homebridge]'
    expect(buildComment(makeReport(), '', { listed: true })).toContain(badge)
    expect(buildComment(makeReport(), '', { listed: false })).not.toContain(badge)
    expect(buildComment(makeReport({ result: 'failed' }), '', { listed: true })).not.toContain(badge)
  })

  it('refuses a result with something strange in it', () => {
    const kept = Buffer.from(JSON.stringify(makeReport({ forkOf: '<b>' }))).toString('base64')
    expect(() => findReport([
      bot(`<!-- plugin-check ${kept} -->`),
    ])).toThrow()
  })

  it('fits in a comment, and always says what to do next', () => {
    const comment = buildComment(makeReport({ result: 'failed' }), 'x'.repeat(100_000), { listed: false })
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
    expect(x.said()).toContain('have **not** started')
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

  const small = {
    warnings: [
      { check: 'licence' },
      { check: 'not-archived' },
    ],
  }

  it.each(['passed', 'needs-person'])('lets a new plugin fix a warning first: %s', async (result) => {
    const x = await run(makeReport({ result, ...small }))
    expect(x.calls).toContainEqual([
      'add',
      ['awaiting-changes'],
    ])
    expect(x.said()).toContain('Fix the points under "Should be fixed". A new plugin')
    expect(x.calls.some(([name]) => name === 'state')).toBe(false)
  })

  it('only asks a new plugin for what its author can fix', async () => {
    const x = await run(makeReport({
      warnings: [
        { check: 'not-archived' },
      ],
    }))
    expect(x.calls).toContainEqual([
      'add',
      ['awaiting-friendly-look'],
    ])
  })

  it('certifies a plugin on the list with a warning, and says so', () => {
    const text = buildComment(makeReport(small), '', { listed: true })
    expect(text).toContain('This version is certified')
    expect(text).toContain('shows it with a warning')
  })

  it('says that a person looks at a new plugin, and not that it is certified', () => {
    const text = buildComment(makeReport(), '', { listed: false })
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
    expect(buildComment(person, '', { listed: false })).toContain('Step 2: [a friendly look at your code]')
    expect(buildComment(person, '', { listed: true })).not.toContain('friendly look')
    const failed = makeReport({
      result: 'failed',
      mustFix: [
        { check: 'licence' },
      ],
    })
    expect(buildComment(failed, '', { listed: false })).toContain('step 2 is [a friendly look at your code](https://github.com/homebridge/plugins/wiki/')
    expect(buildComment(failed, '', { listed: true })).not.toContain('friendly look')
  })

  it('does not say that a version is certified when the plugin is on hold, or when it was not saved', () => {
    const held = buildComment(makeReport(), '', { listed: true, hold: 'It deletes accessories' })
    expect(held).toContain('still on hold:\n\n> It deletes accessories')
    expect(held).not.toContain('is certified')
    const lost = buildComment(makeReport(), '', { listed: true, saved: false })
    expect(lost).toContain('could not be saved')
    expect(lost).not.toContain('is certified')
  })

  it.each([
    [true, true],
    [false, false],
  ])('closes the request of a plugin on the list that passed, when it was saved: %s', async (saved, closed) => {
    const plugin = '@homebridge-plugins/homebridge-noip'
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'check-request-listed-'))
    fs.writeFileSync(path.join(folder, 'levels.json'), JSON.stringify(makeReport({ plugin })))
    fs.writeFileSync(path.join(folder, 'report.md'), 'text')
    const x = setUp()
    await report(x, folder, plugin, saved)
    expect(x.calls.some(([name, state]) => name === 'state' && state === 'closed')).toBe(closed)
  })

  it('asks the team to look when a plugin on hold passed', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'check-request-hold-'))
    const before = process.cwd()
    fs.writeFileSync(path.join(folder, 'levels.json'), JSON.stringify(makeReport()))
    fs.writeFileSync(path.join(folder, 'report.md'), 'text')
    for (const [file, data] of Object.entries({
      'plugin-checks.json': { 'homebridge-example': {} },
      'plugin-holds.json': {
        'homebridge-example': { reason: 'It deletes accessories' },
      },
    })) {
      fs.writeFileSync(path.join(folder, file), JSON.stringify(data))
    }
    process.chdir(folder)
    try {
      const x = setUp()
      await report(x, folder, 'homebridge-example', true)
      expect(x.said()).toContain('still on hold')
      expect(x.calls).toContainEqual([
        'add',
        ['awaiting-friendly-look'],
      ])
    } finally {
      process.chdir(before)
    }
  })

  it('does not say certified when the code of this version has a problem', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'check-request-review-'))
    const before = process.cwd()
    fs.writeFileSync(path.join(folder, 'levels.json'), JSON.stringify(makeReport()))
    fs.writeFileSync(path.join(folder, 'report.md'), 'text')
    fs.writeFileSync(path.join(folder, 'plugin-checks.json'), '{"homebridge-example":{}}')
    process.chdir(folder)
    try {
      const said = async (version) => {
        fs.writeFileSync('plugin-code-reviews.json', JSON.stringify({
          'homebridge-example': { version },
        }))
        const x = setUp()
        await report(x, folder, 'homebridge-example', true)
        return x.said()
      }
      expect(await said(makeReport().version)).toContain('**not certified**')
      expect(await said('0.0.1')).toContain('This version is certified')
    } finally {
      process.chdir(before)
    }
  })

  it('says so when there is no result, or one of another plugin', async () => {
    expect((await run()).said()).toContain('did not finish')
    expect((await run(makeReport({ plugin: 'homebridge-other' }))).said()).toContain('did not finish')
  })
})

describe('the labels of the team', () => {
  const comments = [
    bot(buildComment(makeReport(), '', { listed: false })),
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
