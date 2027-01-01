import type { AddressInfo } from 'node:net'

import type { CheckId } from './findings.ts'

import { Buffer } from 'node:buffer'
import childProcess, { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

import fs from 'fs-extra'
import { request } from 'undici'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CHECKS } from '../levels.js'
import { CheckHomebridgePlugin, supports } from './index.ts'

vi.mock('undici', () => ({
  request: vi.fn(),
}))

describe('validateBugsUrl', () => {
  let checker: any

  beforeEach(() => {
    process.env.HOMEBRIDGE_PLUGIN_NAME = 'homebridge-example'
    checker = new CheckHomebridgePlugin()
  })

  it('reads the GitHub owner and repo from a GitHub bugs url', () => {
    checker.validateBugsUrl({
      bugs: { url: 'https://github.com/owner/homebridge-example/issues' },
    })

    expect(checker.gitHubAuthor).toBe('owner')
    expect(checker.gitHubRepo).toBe('homebridge-example')
    expect(checker.failed).toEqual([])
  })

  it('fails when the bugs url is not on GitHub, instead of skipping the GitHub checks', () => {
    // homebridge/plugins#1341 passed every check with its source on a self-hosted GitLab
    checker.validateBugsUrl({
      bugs: { url: 'https://gitlab.example.com/owner/homebridge-example/issues' },
    })

    expect(checker.gitHubAuthor).toBe('')
    expect(checker.gitHubRepo).toBe('')
    expect(checker.failed).toHaveLength(1)
    expect(checker.failed[0]).toMatch(/^GitHub Repo: the source code must be on a public GitHub repository/)
    expect(checker.failed[0]).toContain('https://gitlab.example.com/owner/homebridge-example/issues')
  })

  it('does not add a GitHub failure when the bugs url is missing, as that already fails', () => {
    checker.validateBugsUrl({})

    expect(checker.failed).toEqual(['Package JSON: `bugs.url` missing'])
  })
})

describe('validateNodeVersion', () => {
  let checker: any

  beforeEach(() => {
    process.env.HOMEBRIDGE_PLUGIN_NAME = 'homebridge-example'
    checker = new CheckHomebridgePlugin()
    vi.mocked(request).mockResolvedValue({
      body: {
        json: async () => [
          'v26.13.0',
          'v24.18.0',
          'v22.23.0',
          'v20.20.0',
        ].map(version => ({ version })),
      },
    } as any)
  })

  it('passes a plugin that supports every required Node version', async () => {
    await checker.validateNodeVersion('^22.12.0 || ^24.0.0 || ^26.0.0')

    expect(checker.failed).toEqual([])
    expect(checker.passed).toHaveLength(3)
  })

  it('fails a plugin that does not allow Node 26', async () => {
    await checker.validateNodeVersion('^22.12.0 || ^24.0.0')

    expect(checker.failed).toEqual(['Package JSON: `engines.node` property is not compatible with Node 26'])
  })
})

describe('testCodeSafety', () => {
  // What a person has to look at, for a plugin with this source code
  async function flagsFor(source: string): Promise<string> {
    process.env.HOMEBRIDGE_PLUGIN_NAME = 'homebridge-example'
    const checker: any = new CheckHomebridgePlugin()
    const root = mkdtempSync(join(tmpdir(), 'code-safety-'))
    try {
      const pluginPath = join(root, 'node_modules', 'homebridge-example')
      mkdirSync(pluginPath, { recursive: true })
      writeFileSync(join(pluginPath, 'index.js'), source)
      checker.testPath = root
      checker.packageName = 'homebridge-example'
      await checker.testCodeSafety()
      return JSON.stringify(checker.manualReview)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it.each([
    'if (process.env.DEBUG) {}',
    'const { DEBUG } = process.env',
    'const mode = import.meta.env.MODE',
    'spawn(cmd, { env: options?.env })',
    'const debug = getProcess().env.DEBUG',
    'spawn(cmd, { env: { ...env, DEBUG: 1 } })',
  ])('does not report an env property as an environment file: %s', async (source) => {
    expect(await flagsFor(source)).not.toContain('accesses environment files')
  })

  it.each([
    'readFileSync(\'.env\')',
    'readFileSync(join(home, ".env.local"))',
    // eslint-disable-next-line no-template-curly-in-string
    'readFileSync(`${home}/.env`)',
    'readFileSync("../.env")',
  ])('still reports an environment file: %s', async (source) => {
    expect(await flagsFor(source)).toContain('accesses environment files')
  })
})

describe('code safety - key files', () => {
  async function outcomeFor(source: string): Promise<string | undefined> {
    process.env.HOMEBRIDGE_PLUGIN_NAME = 'homebridge-example'
    const checker: any = new CheckHomebridgePlugin()
    const root = mkdtempSync(join(tmpdir(), 'key-files-'))
    try {
      const plugin = join(root, 'node_modules', 'homebridge-example')
      mkdirSync(plugin, { recursive: true })
      writeFileSync(join(plugin, 'package.json'), '{}')
      writeFileSync(join(plugin, 'index.js'), source)
      checker.testPath = root
      await checker.testCodeSafety()
      return checker.findings.find((x: any) => x.check === 'no-secret-files')?.outcome
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it.each([
    'const { privateKey } = crypto.generateKeyPairSync("ec")',
    'const hidden = ["password", "private_key"]',
    'readerPrivateKeys = new Map()',
  ])('does not report a key of the plugin itself: %s', async (source) => {
    expect(await outcomeFor(source)).toBe('pass')
  })

  it.each([
    'readFileSync(join(home, ".ssh/config"))',
    'readFileSync(join(home, "id_ed25519"))',
    'readFileSync("/etc/ssl/private/server.key")',
    'readdirSync("/etc/ssh")',
    'readdirSync(join(home, ".gnupg/keys"))',
    'readFileSync("/etc/shadow")',
  ])('reports key files of the computer: %s', async (source) => {
    expect(await outcomeFor(source)).toBe('problem')
  })
})

describe('connection monitor', () => {
  it('knows which addresses could not be reached', async () => {
    process.env.HOMEBRIDGE_PLUGIN_NAME = 'homebridge-example'
    const checker: any = new CheckHomebridgePlugin()
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'connection-monitor-')))
    try {
      writeFileSync(join(root, 'monitor.js'), checker.createHttpMonitoringScript())
      const { status, stderr } = spawnSync(process.execPath, [
        '-r',
        join(root, 'monitor.js'),
        '-e',
        `
          const net = require('net')
          const server = net.createServer(x => x.end()).listen(0, '127.0.0.1', () => {
            net.connect(server.address().port, '127.0.0.1').on('close', () => server.close())
          })
          net.connect(1, '127.0.0.1').on('error', () => {})
          net.connect({ host: 'registry.npmjs.org', port: 1, lookup: (host, options, done) => done(new Error('no internet')) }).on('error', () => {})
          fetch('http://127.0.0.1:2').catch(() => {})
        `,
      ], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          HB_STORAGE_PATH: root,
          HTTP_MONITOR_LOG: join(root, 'http-requests.json'),
        },
      })
      expect(status, stderr).toBe(0)
      const { unreached } = await checker.readMonitorLogs(root)
      expect(unreached).toContain('127.0.0.1:1')
      expect(unreached.every((x: string) => ['127.0.0.1:1', '127.0.0.1:2'].includes(x))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('web request monitor', () => {
  // Runs code with a library next to it, the way a plugin runs in the checks
  function run(code: string, libraries: Record<string, string> = {}): { output: string, urls: string[] } {
    process.env.HOMEBRIDGE_PLUGIN_NAME = 'homebridge-example'
    const checker: any = new CheckHomebridgePlugin()
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'request-monitor-')))
    try {
      writeFileSync(join(root, 'monitor.js'), checker.createHttpMonitoringScript())
      for (const [name, source] of Object.entries(libraries)) {
        mkdirSync(join(root, 'node_modules', name), { recursive: true })
        writeFileSync(join(root, 'node_modules', name, 'index.js'), source)
      }
      const log = join(root, 'requests.json')
      const { status, stdout, stderr } = spawnSync(process.execPath, [
        '-r',
        join(root, 'monitor.js'),
        '-e',
        code,
      ], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          HB_STORAGE_PATH: root,
          HTTP_MONITOR_LOG: log,
        },
      })
      expect(status, stderr).toBe(0)
      let urls: string[] = []
      try {
        urls = JSON.parse(readFileSync(log, 'utf8')).map((x: { url: string }) => x.url)
      } catch {
        // There were no requests
      }
      return { output: stdout, urls }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it.each([
    'axios',
    'got',
    'node-fetch',
    'request',
    'superagent',
  ])('leaves all parts of %s as they are', (name) => {
    const library = `
      class Part {}
      module.exports = () => {}
      module.exports.defaults = () => 'defaults'
      module.exports.Part = Part
    `
    const { output } = run(`
      const library = require('${name}')
      console.log(library.defaults(), new library.Part() instanceof library.Part)
    `, { [name]: library })

    expect(output).toContain('defaults true')
  })

  it('sees the requests of a library through the http modules', () => {
    const { urls } = run(`
      require('request')('https://example.com/path').on('error', () => {}).destroy()
    `, { request: 'module.exports = url => require("https").get(url)' })

    expect(urls).toEqual(['https://example.com/path'])
  })
})

describe('disk write monitor', () => {
  // Runs a snippet under the runtime monitor script (as Homebridge is run in the checks)
  // and returns the paths it reported as written outside the storage directory, once
  // each, as the checker reports them (appendFileSync also goes through writeFileSync).
  function reportedWrites(snippet: string): string[] {
    process.env.HOMEBRIDGE_PLUGIN_NAME = 'homebridge-example'
    const checker: any = new CheckHomebridgePlugin()
    // Not in the temp folder: on Linux that is `/tmp`, and a plugin may write there
    const root = realpathSync(mkdtempSync(join(process.cwd(), 'node_modules/disk-monitor-')))
    try {
      const storage = join(root, 'storage')
      const outside = join(root, 'outside')
      const monitor = join(root, 'http-monitor.js')
      writeFileSync(monitor, checker.createHttpMonitoringScript())
      mkdirSync(storage)
      mkdirSync(outside)

      const result = spawnSync(process.execPath, ['-r', monitor, '-e', snippet], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          HB_STORAGE_PATH: storage,
          HTTP_MONITOR_LOG: join(storage, 'http-requests.json'),
          STORAGE: storage,
          OUTSIDE: outside,
          // Keep the system temp dir out of the way, as it is allowed by the monitor
          TMPDIR: storage,
        },
      })
      expect(result.status, result.stderr).toBe(0)

      let writes: Array<{ path: string }> = []
      try {
        writes = JSON.parse(readFileSync(join(storage, 'http-requests-writes.json'), 'utf8'))
      } catch {
        // No writes outside the storage directory were reported
      }
      return [
        ...new Set(writes.map(w => w.path.replace(root, '<root>'))),
      ]
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it('does not report a write through a descriptor opened inside the storage directory', () => {
    // Homebridge's StorageService saves the accessory cache this way on shutdown, which
    // used to be reported as a write to <test-area>/<fd>
    const writes = reportedWrites(`
      const fs = require('fs')
      const path = require('path')
      const fd = fs.openSync(path.join(process.env.STORAGE, 'cachedAccessories.tmp'), 'w')
      fs.writeFileSync(fd, '[]')
      fs.closeSync(fd)
      fs.writeFileSync(1, '')
    `)

    expect(writes).toEqual([])
  })

  it('still reports writes through descriptors and file handles opened outside the storage directory', () => {
    const writes = reportedWrites(`
      const fs = require('fs')
      const fsp = require('fs/promises')
      const path = require('path')
      const out = process.env.OUTSIDE
      const fd = fs.openSync(path.join(out, 'sync.json'), 'w')
      fs.writeFileSync(fd, 'x')
      fs.closeSync(fd)
      fs.open(path.join(out, 'callback.json'), 'w', (err, cbFd) => {
        if (err) throw err
        fs.appendFileSync(cbFd, 'x')
        fs.closeSync(cbFd)
        fsp.open(path.join(out, 'promise.json'), 'w').then(async (handle) => {
          await fsp.writeFile(handle, 'x')
          await handle.close()
        })
      })
    `)

    expect(writes).toEqual([
      '<root>/outside/sync.json',
      '<root>/outside/callback.json',
      '<root>/outside/promise.json',
    ])
  })

  it('still reports a write to a path outside the storage directory', () => {
    const writes = reportedWrites(`
      require('fs').writeFileSync(require('path').join(process.env.OUTSIDE, 'plain.json'), 'x')
    `)

    expect(writes).toEqual(['<root>/outside/plain.json'])
  })
})

describe('secret file monitor', () => {
  it('reports secret files, but not the code of a library with such a name', () => {
    process.env.HOMEBRIDGE_PLUGIN_NAME = 'homebridge-example'
    const checker: any = new CheckHomebridgePlugin()
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'file-monitor-')))
    try {
      writeFileSync(join(root, 'monitor.js'), checker.createHttpMonitoringScript())
      const files = [
        'node_modules/jose/lib/help/asn1/ec_private_key.js',
        'node_modules/@pnpm/config.env-replace/dist/index.js',
        'node_modules/library/private_key.pem',
        'node_modules/library/.env',
        'node_modules/../.ssh/key.js',
        '.ssh/id_rsa',
      ]
      const { status, stderr } = spawnSync(process.execPath, [
        '-r',
        join(root, 'monitor.js'),
        '-e',
        `for (const file of ${JSON.stringify(files)}) try { require('fs').readFileSync(file) } catch {}`,
      ], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          HB_STORAGE_PATH: root,
          HTTP_MONITOR_LOG: join(root, 'requests.json'),
        },
      })
      expect(status, stderr).toBe(0)

      const seen = JSON.parse(readFileSync(join(root, 'requests-files.json'), 'utf8')).map((x: any) => x.path)
      expect([
        ...new Set(seen),
      ]).toEqual(files.slice(2))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('the findings for the three levels', () => {
  function checkerFor(files: Record<string, unknown> = {}): { checker: any, outcomes: () => Record<string, string>, clean: () => void } {
    process.env.HOMEBRIDGE_PLUGIN_NAME = 'homebridge-example'
    const checker: any = new CheckHomebridgePlugin()
    const root = mkdtempSync(join(tmpdir(), 'findings-'))
    const pluginPath = join(root, 'node_modules', 'homebridge-example')
    mkdirSync(pluginPath, { recursive: true })
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(join(pluginPath, name, '..'), { recursive: true })
      writeFileSync(join(pluginPath, name), typeof content === 'string'
        ? content
        : JSON.stringify(content))
    }
    checker.testPath = root
    return {
      checker,
      outcomes: () => Object.fromEntries(checker.findings.map((x: any) => [x.check, x.outcome])),
      clean: () => rmSync(root, { recursive: true, force: true }),
    }
  }

  it.each([
    [
      'a licence',
      { license: 'MIT' },
      {},
      'pass',
    ],
    [
      'an old list of licences',
      {
        licenses: [
          { type: 'MIT' },
        ],
      },
      {},
      'pass',
    ],
    [
      'only a licence file',
      {},
      { 'LICENCE.md': 'MIT' },
      'pass',
    ],
    ['no licence', {}, {}, 'problem'],
    [
      'an empty licence',
      { license: '' },
      {},
      'problem',
    ],
    [
      'a licence that allows nothing',
      { license: 'UNLICENSED' },
      { LICENSE: 'All rights reserved' },
      'problem',
    ],
  ])('reads %s, without changing the Verified results', async (_name, packageJson, files, outcome) => {
    const { checker, outcomes, clean } = checkerFor(files)
    try {
      await checker.validateLicence(packageJson)
    } finally {
      clean()
    }

    expect(outcomes()).toEqual({ licence: outcome })
    expect([
      ...checker.passed,
      ...checker.failed,
    ]).toEqual([])
  })

  it.each([
    'git+https://github.com/owner/homebridge-example.git',
    'https://www.github.com/owner/homebridge-example',
    'https://github.com/owner/homebridge-example/tree/latest/packages/a',
    'git@github.com:owner/homebridge-example.git',
    'git://github.com/owner/homebridge-example.git#main',
    'github:owner/homebridge-example',
    'owner/homebridge-example',
  ])('finds the repository without a bugs url: %s', (url) => {
    const { checker, clean } = checkerFor()
    clean()
    checker.findRepository({
      repository: { url },
    })

    expect([checker.gitHubAuthor, checker.gitHubRepo]).toEqual(['owner', 'homebridge-example'])
    expect(checker.findings).toEqual([])
  })

  it.each([
    undefined,
    'https://gitlab.com/owner/homebridge-example',
    'https://evilgithub.com/owner/homebridge-example',
    'gitlab:owner/homebridge-example',
  ])('reports a plugin without a repository on GitHub: %s', (url) => {
    const { checker, outcomes, clean } = checkerFor()
    clean()
    checker.findRepository({ repository: url })

    expect(checker.gitHubRepo).toBe('')
    expect(outcomes()).toEqual({ 'source-public': 'problem' })
  })

  it.each([
    [
      'the old style of required',
      {
        username: { type: 'string', required: true },
      },
      'problem',
      'pass',
    ],
    [
      'the old style deep in a list',
      {
        devices: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              ip: { type: 'string', required: false },
            },
          },
        },
      },
      'problem',
      'pass',
    ],
    [
      'another mistake',
      {
        username: { type: 'text' },
      },
      'pass',
      'problem',
    ],
    [
      'both',
      {
        username: { type: 'text', required: true },
      },
      'problem',
      'problem',
    ],
    [
      'a field that is called required',
      {
        required: { type: 'boolean', default: true },
      },
      'pass',
      'pass',
    ],
  ])('tells the old style of required apart from other mistakes: %s', (_name, properties, oldRequired, valid) => {
    const { checker, outcomes, clean } = checkerFor()
    clean()
    checker.validateJsonSchema({
      schema: { type: 'object', properties },
    })

    expect(outcomes()).toEqual({ 'schema-required-list': oldRequired, 'schema-valid': valid })
  })

  it.each([
    ['ip', true],
    ['ipAddress', true],
    ['ipaddress', true],
    ['deviceIP', true],
    ['tvIpAddress', true],
    ['device_ip', true],
    ['description', false],
    ['equipment', false],
    ['tipText', false],
  ])('fills in an address only for fields that are one: %s', (name, isAddress) => {
    const { checker, clean } = checkerFor()
    clean()
    expect(checker.getBaseValueForPropertyName(name) === '192.168.1.100').toBe(isAddress)
  })

  it('says which error stopped Homebridge', () => {
    const { checker, clean } = checkerFor()
    clean()
    expect(checker.findErrorLine(['STDOUT: fine\n', 'STDERR: \nError: getaddrinfo ENOTFOUND tv\n    at lookup'])).toBe('Error: getaddrinfo ENOTFOUND tv')
    expect(checker.findErrorLine(['STDOUT: AssertionError [ERR_ASSERTION]: Cannot generate setupURI'])).toBeUndefined()
  })

  it('can install a plugin when npm writes a lot of text', () => {
    const { checker, clean } = checkerFor()
    clean()
    const folder = mkdtempSync(join(tmpdir(), 'fake-npm-'))
    const path = process.env.PATH
    try {
      writeFileSync(join(folder, 'npm'), '#!/bin/sh\nhead -c 3000000 /dev/zero | tr "\\0" x >&2\necho 1.2.3\n', { mode: 0o755 })
      process.env.PATH = `${folder}:${path}`
      checker.testPath = folder
      expect(checker.npm(['view']).trim()).toBe('1.2.3')
    } finally {
      process.env.PATH = path
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it('needs no schema when the plugin has its own settings page', () => {
    const own = checkerFor()
    own.clean()
    own.checker.validateJsonSchema({ customUi: true })
    expect(own.outcomes()).toEqual({ 'schema-required-list': 'pass', 'schema-valid': 'pass' })

    const none = checkerFor()
    none.clean()
    none.checker.validateJsonSchema({})
    expect(none.outcomes()).toEqual({ 'schema-valid': 'problem' })
  })

  it('does not start an accessory plugin with settings of a platform', () => {
    const { checker, outcomes, clean } = checkerFor()
    clean()
    const names = (pluginType: string) => {
      checker.configSchema = {
        pluginAlias: 'Example',
        pluginType,
        schema: {
          type: 'object',
          properties: {
            ip: { type: 'string' },
          },
        },
      }
      return checker.generateTestScenarios().map((x: any) => x.name)
    }

    expect(names('platform')).toContain('platform only')
    expect(names('accessory')).toEqual(['no config'])
    expect(outcomes()).toEqual({ 'starts-with-settings': 'skipped' })
    expect(checker.generateFullValidConfig()).toBeNull()
  })

  it('makes the settings for the test when `required` of the whole schema is `true`, and not a list', () => {
    // homebridge-texecom-full
    const { checker, clean } = checkerFor()
    clean()
    checker.configSchema = {
      pluginAlias: 'Example',
      pluginType: 'platform',
      schema: {
        type: 'object',
        required: true,
        properties: {
          name: { type: 'string', default: 'Example', required: true },
          ip: { type: 'string' },
        },
      },
    }

    expect(checker.generateMinimalRequiredConfig()).toEqual({ platform: 'Example', name: 'Example' })
    expect(checker.generateTestScenarios().map((x: any) => x.name)).toContain('platform only')
  })

  it.each([
    [
      'next to the fields',
      { properties: {} },
      'next to `properties`',
    ],
    [
      'when the fields are not in `properties`',
      {
        ip: { type: 'string' },
      },
      'move your fields into',
    ],
  ])('says how to add a missing type %s', (_name, schema, text) => {
    const { checker, clean } = checkerFor()
    clean()
    checker.validateJsonSchema({ schema })

    const [problem] = checker.findings.filter((x: any) => x.check === 'schema-valid' && x.outcome === 'problem')
    expect(problem.message).toContain('"type": "object"')
    expect(problem.message).toContain(text)
  })

  it('uses ports that Linux does not give to other connections', () => {
    // 900 and up to 999 are added to it. The range of Linux starts at 32768
    expect((CheckHomebridgePlugin as any).CONSTANTS.HOMEBRIDGE_PORT_BASE + 999).toBeLessThan(32768)
  })

  it.each([
    [[], true],
    [
      ['linux', 'darwin'],
      true,
    ],
    [
      ['!win32'],
      true,
    ],
    [
      ['darwin'],
      false,
    ],
    [
      ['!linux'],
      false,
    ],
  ])('knows if a plugin for %j works on Linux', (systems, works) => {
    expect(supports(systems, 'linux')).toBe(works)
  })

  it.each([
    [
      'any',
      [],
      [],
      { installs: 'problem' },
    ],
    [
      'Mac',
      ['darwin'],
      [],
      { 'runs-here': 'problem' },
    ],
    [
      'other',
      ['linux'],
      [`!${process.arch}`],
      { 'runs-here': 'problem' },
    ],
  ])('only blames a plugin for %s computers when it could have been installed here', (_name, systems, processors, expected) => {
    const { checker, outcomes, clean } = checkerFor()
    clean()
    checker.supportedSystems = systems
    checker.supportedProcessors = processors
    checker.noteFailedInstall('Installation: failed to install [1]')

    expect(outcomes()).toEqual(expected)
    // The Verified checks still say the same
    expect(checker.failed).toEqual(['Installation: failed to install [1]'])
  })

  it('does not blame a plugin for writing to the folder that our settings gave it', () => {
    const { checker, clean } = checkerFor()
    clean()
    checker.testPath = '/workspace/test-area'
    checker.collectDiskWrites([
      '/workspace/test-area/test-value',
      '/workspace/test-area/test-value/spec',
      '/workspace/test-area/test-value-2',
      '/etc/test-value',
    ].map(path => ({ path })))
    checker.collectDiskWrites(undefined)

    expect([...checker.diskWritePaths]).toEqual(['/workspace/test-area/test-value-2', '/etc/test-value'])
  })

  it('reads which systems the plugin supports', async () => {
    const { checker, clean } = checkerFor({
      'package.json': {
        os: 'darwin',
        cpu: ['x64'],
        engines: {},
      },
    })
    await checker.testPackageJson()
    clean()

    expect(checker.supportedSystems).toEqual(['darwin'])
    expect(checker.supportedProcessors).toEqual(['x64'])
  })

  it.each([
    [
      'EAFNOSUPPORT, Address family not supported by protocol',
      false,
      { 'runs-here': 'problem' },
    ],
    [
      'Cannot find module',
      true,
      { loads: 'problem' },
    ],
  ])('asks a person about a plugin that needs Bluetooth to load: %s', async (error, canRun, expected) => {
    const { checker, outcomes, clean } = checkerFor()
    clean()
    checker.ensureHomebridgeInstalled = async () => {}
    checker.loadPlugin = async () => ({ initializer: null, names: [], error })

    expect(await checker.testPluginLoads()).toBe(canRun)
    expect(outcomes()).toEqual(expected)
    expect(checker.failed).toEqual([`Package JSON: failed to import plugin as ${error}`])
  })

  it('finds code that nobody can read, words about paying, and packages from somewhere else', async () => {
    const { checker, outcomes, clean } = checkerFor({
      'package.json': {
        dependencies: { good: '^1.0.0' },
        optionalDependencies: { other: 'git+https://gitlab.com/a/b.git' },
      },
      'worker': '\x7FELF',
      'index.js': 'log("Pro subscription inactive")',
      'README.md': 'Start your free trial of the Pro version',
    })
    try {
      await checker.testOpenAndFree()
    } finally {
      clean()
    }

    expect(outcomes()).toEqual({ 'npm-dependencies': 'problem', 'readable-code': 'problem', 'free-to-use': 'problem' })
    const where = (check: string) => checker.findings.find((x: any) => x.check === check).where
    expect(where('readable-code')).toEqual(['worker'])
    // A new version with the same words in other files is not asked again
    expect(where('free-to-use')).toEqual(['a paid version', 'a trial'])
    // The old Verified checks do not have these
    expect(checker.failed).toEqual([])
    expect(checker.manualReview).toEqual([])
  })

  it('asks about IDs that can change, with the file and the line, and does not fail for it', async () => {
    const text = '`lamp:$' + '{config.name}`'
    const code = `log(api.hap.uuid.generate(${text}))\n`
    const { checker, outcomes, clean } = checkerFor({
      'dist/platform.js': `// Lamps\n${code}`,
      'lib/a.js': `${code}${code}${code}`,
      // These make no accessories
      'homebridge-ui/server.js': code,
      'test/platform.js': code,
      'dist/platform.test.js': code,
      'src/platform.ts': code,
      // Nobody can read this one
      'lib/broken.js': `${code}}}}`,
      'lib/packed.js': `${code}${'a;'.repeat(6000)}`,
    })
    try {
      await checker.readAccessoryIds()
    } finally {
      clean()
    }

    expect(outcomes()).toEqual({ 'stable-accessory-id': 'problem' })
    const [{ message, where }] = checker.findings
    expect(where).toEqual([
      'dist/platform.js:2',
      'lib/a.js:1',
      'lib/a.js:2',
      'lib/a.js:3',
    ])
    expect(message).toContain(`\n    - \`dist/platform.js\`, line 2: \`\` api.hap.uuid.generate(${text}) \`\`\n`)
    expect(message).toContain('\n    - and 1 more\n')
    expect(message).toContain('https://developers.homebridge.io/#/certification/common-mistakes#')
    expect([checker.failed, checker.manualReview]).toEqual([[], []])
  })

  it('has no question when the ID of an accessory stays the same', async () => {
    const { checker, outcomes, clean } = checkerFor({ 'index.js': 'uuid.generate(device.serialNumber)' })
    try {
      await checker.readAccessoryIds()
    } finally {
      clean()
    }

    expect(outcomes()).toEqual({ 'stable-accessory-id': 'pass' })
  })

  it('has nothing to say about a plugin that is open and free', async () => {
    const { checker, outcomes, clean } = checkerFor({ 'package.json': {}, 'index.js': 'export default 1' })
    try {
      await checker.testOpenAndFree()
    } finally {
      clean()
    }
    expect(outcomes()).toEqual({ 'npm-dependencies': 'pass', 'readable-code': 'pass', 'free-to-use': 'pass' })
  })

  it.each([
    [
      { '1.0.0': 500, '1.1.0': 400 },
      'problem',
    ],
    [
      { '1.0.0': 500, '1.1.0': 300 },
      'pass',
    ],
    // Someone is working on a beta
    [
      { '1.0.0': 500, '1.1.0-beta.0': 10 },
      'pass',
    ],
    [{}, 'error'],
  ])('looks if there was a new version in the last year (%#)', (days, outcome) => {
    const { checker, outcomes, clean } = checkerFor()
    clean()
    const ago = (count: number) => new Date(Date.now() - count * 86_400_000).toISOString()
    checker.checkAge({
      versions: days,
      time: {
        modified: ago(0),
        ...Object.fromEntries(Object.entries(days).map(([version, count]) => [
          version,
          ago(count),
        ])),
      },
    })
    expect(outcomes()).toEqual({ 'recent-version': outcome })
  })

  it('asks npm for the long answer, as the short one has no dates', async () => {
    const { checker, outcomes, clean } = checkerFor()
    clean()
    vi.mocked(request).mockImplementation((async (_url: string, { headers }: any) => ({
      body: {
        json: async () => ({
          'dist-tags': { latest: '1.0.0' },
          'versions': { '1.0.0': {} },
          ...(headers.accept === 'application/json' && {
            time: {
              '1.0.0': new Date().toISOString(),
            },
          }),
        }),
      },
    })) as any)
    await checker.testNpmPackage()
    expect(outcomes()).toEqual({
      'not-a-beta': 'pass',
      'not-deprecated': 'pass',
      'npm-provenance': 'problem',
      'recent-version': 'pass',
    })
    // Without it, each local package gets "The checks did not finish"
    expect(Object.keys(outcomes()).filter(id => !CHECKS[id as CheckId].publishedOnly)).toEqual([])
  })

  it.each([
    [
      {
        attestations: {
          url: 'https://registry.npmjs.org/x',
          provenance: { predicateType: 'https://slsa.dev/provenance/v1' },
        },
      },
      'pass',
    ],
    // npm also has other proofs, and they do not say where the package was built
    [
      {
        attestations: { url: 'https://registry.npmjs.org/x' },
      },
      'problem',
    ],
    [{}, 'problem'],
    [undefined, 'problem'],
  ])('looks if npm can show where the normal version was built (%#)', async (dist, outcome) => {
    const { checker, outcomes, clean } = checkerFor()
    clean()
    vi.mocked(request).mockImplementation((async () => ({
      body: {
        json: async () => ({
          'dist-tags': { latest: '1.0.0' },
          'versions': {
            '1.0.0': { dist },
            '1.1.0-beta.0': {
              dist: {
                attestations: { provenance: {} },
              },
            },
          },
        }),
      },
    })) as any)
    await checker.testNpmPackage()
    expect(outcomes()['npm-provenance']).toBe(outcome)
  })

  it.each([
    ['1.2.3', 'pass'],
    ['4.0.0-beta.4', 'problem'],
    ['4.4.21-valve.15', 'problem'],
  ])('does not want a beta as the version that everyone gets: %s', async (version, outcome) => {
    const { checker, outcomes, clean } = checkerFor()
    clean()
    vi.mocked(request).mockResolvedValue({
      body: {
        json: async () => ({
          'dist-tags': { latest: version },
          'versions': { [version]: {} },
        }),
      },
    } as any)
    await checker.testNpmPackage()
    expect(outcomes()['not-a-beta']).toBe(outcome)
  })

  it('names every file with a flag, not only the first two', async () => {
    const { checker, clean } = checkerFor({ 'c.js': 'eval("1")', 'a.js': 'eval("1")', 'b.js': 'new Function("1")' })
    try {
      await checker.testCodeSafety()
    } finally {
      clean()
    }

    const flags = checker.findings.filter((x: any) => x.check === 'no-dynamic-code')
    expect(flags.map((x: any) => x.where)).toEqual([
      ['a.js', 'c.js'],
      ['b.js'],
    ])
  })

  it.each([
    ['with new', 'const f = new Function("a", "return a")', true],
    ['without new', 'const f = Function("a", "return a")', true],
    ['a longer name', 'isFunction(x); _.isFunction (x)', false],
    ['a function of an object', 'types.Function(x)', false],
    ['a word in a text', 'if (typeof x === "function") call(x)', false],
  ])('text that runs as code: %s', async (_name, code, found) => {
    const { checker, clean } = checkerFor({ 'index.js': code })
    try {
      await checker.testCodeSafety()
    } finally {
      clean()
    }
    expect(checker.findings.some((x: any) => x.check === 'no-dynamic-code' && x.outcome !== 'pass')).toBe(found)
  })

  it('also reads files that end in cjs and mjs', async () => {
    const { checker, clean } = checkerFor({ 'a.cjs': 'eval("1")', 'b.mjs': 'eval("1")', 'c.txt': 'eval("1")' })
    try {
      await checker.testCodeSafety()
    } finally {
      clean()
    }
    expect(checker.findings.find((x: any) => x.check === 'no-dynamic-code')?.where).toEqual(['a.cjs', 'b.mjs'])
  })

  it('leaves out TypeScript tests, as Node cannot run those from here', async () => {
    const { checker, clean } = checkerFor({ 'a.test.ts': 'eval("1")', 'b.test.js': 'eval("1")', 'c.ts': 'eval("1")' })
    try {
      await checker.testCodeSafety()
    } finally {
      clean()
    }
    expect(checker.findings.find((x: any) => x.check === 'no-dynamic-code')?.where).toEqual(['b.test.js', 'c.ts'])
  })

  it.each([
    ['a name from a setting', 'require(config.codec)', true],
    ['a name that is put together', 'const x = load(module.require(folder + name))', true],
    ['a fixed name', 'require("./lib/a.js")', false],
    ['a fixed name with spaces', 'require( "os" ); require(\n  \'path\'\n)', false],
    ['a name from a setting with spaces', 'require( config.codec )', true],
    ['a function of the plugin with the same name', 'onGet(() => state(this.require()))', false],
    ['a longer name', 'app.addRequire(name); mustrequire(name)', false],
    ['a method of the plugin with that name', 'class A {\n  require(id) {\n    return 1\n  }\n}', false],
    ['a line of comment', '  // Works before require(ESM) was there\nstart()', false],
    ['code in a text that looks like a comment', 'const a = `\n// $' + '{require(name)}`', true],
    ['code after a comment', '// Load it\nrequire(name)', true],
  ])('looks at which code is loaded: %s', async (_name, code, flagged) => {
    const { checker, clean } = checkerFor({ 'a.js': code })
    try {
      await checker.testCodeSafety()
    } finally {
      clean()
    }
    expect(checker.findings.some((x: any) => x.check === 'no-dynamic-require' && x.outcome !== 'pass')).toBe(flagged)
  })

  it.each([
    ['an example', '{"schema":{"properties":{"key":{"type":"string","placeholder":"/home/pi/.ssh/id_rsa"}}}}', false],
    ['a description', '{"schema":{"properties":{"key":{"description":"Such as ~/.ssh/id_rsa"}}}}', false],
    ['a list of examples', '{"schema":{"properties":{"key":{"examples":["~/.ssh/id_rsa"]}}}}', false],
    ['a value that the plugin uses', '{"schema":{"properties":{"key":{"default":"~/.ssh/id_rsa"}}}}', true],
    ['a value below a setting with the name of a text', '{"schema":{"properties":{"title":{"default":"~/.ssh/id_rsa"}}}}', true],
    ['a file that is not valid', '{"placeholder":"~/.ssh/id_rsa"', true],
  ])('looks for key files in the settings screen, but not in its texts: %s', async (_name, schema, flagged) => {
    const { checker, clean } = checkerFor({ 'config.schema.json': schema })
    try {
      await checker.testCodeSafety()
    } finally {
      clean()
    }
    expect(checker.findings.some((x: any) => x.check === 'no-secret-files' && x.outcome !== 'pass')).toBe(flagged)
  })

  it('says that a website did not answer, instead of blaming the plugin', async () => {
    const { checker, outcomes, clean } = checkerFor()
    clean()
    vi.mocked(request).mockRejectedValue(new Error('no answer'))
    await checker.validateNodeVersion('^22')

    expect(outcomes()).toEqual({ 'node-versions': 'error' })
    expect(checker.failed).toHaveLength(1)
  })

  it.each([
    ['nothing is wrong', [], 1],
    [
      'it cannot run here',
      [],
      0,
      false,
    ],
    [
      'the files of the plugin have a problem',
      ['Package JSON: `homepage` missing'],
      1,
    ],
    [
      'the files have a problem and there is no plugin alias',
      ['Config Schema JSON: missing'],
      0,
      true,
      {},
    ],
  ])('decides whether to start Homebridge when %s', async (_name, failed, times, canRun = true, configSchema: object = { pluginAlias: 'Example' }) => {
    const { checker, clean } = checkerFor()
    clean()
    const steps = ['createTestArea', 'install']
    steps.forEach(name => checker[name] = async () => {})
    checker.testPluginLoads = async () => canRun
    checker.testRuntimeBehavior = vi.fn()
    const readJson = vi.spyOn(fs, 'readJson').mockResolvedValue({
      version: '1.2.3',
      failed,
      configSchema,
    })
    const getuid = vi.spyOn(process as any, 'getuid').mockReturnValue(0)
    try {
      await checker.runPlugin()
    } finally {
      readJson.mockRestore()
      getuid.mockRestore()
    }

    expect(checker.testRuntimeBehavior).toHaveBeenCalledTimes(times)
    expect(checker.packageVersion).toBe('1.2.3')
  })

  it.each([
    ['nothing', {}, false, 'pass', 'pass'],
    [
      'only small problems',
      { moderate: 2 },
      true,
      'pass',
      'pass',
    ],
    [
      'a high problem',
      { high: 1 },
      true,
      'pass',
      'problem',
    ],
    [
      'a critical problem',
      { critical: 1 },
      true,
      'problem',
      'pass',
    ],
  ])('reports both levels of security problems when npm finds %s', async (_name, vulnerabilities, npmFails, critical, high) => {
    const { checker, outcomes, clean } = checkerFor()
    clean()
    const output = JSON.stringify({
      metadata: { vulnerabilities },
    })
    checker.lockDependencies = async () => '.'
    const execSync = vi.spyOn(childProcess, 'execSync').mockImplementation(() => {
      if (npmFails) {
        throw Object.assign(new Error('Command failed: npm audit'), { stdout: output })
      }
      return output
    })
    try {
      await checker.testSecurityVulnerabilities()
    } finally {
      execSync.mockRestore()
    }

    expect(outcomes()).toEqual({ 'no-critical-vulnerabilities': critical, 'no-high-vulnerabilities': high })
  })
})

describe('without internet', () => {
  function checkerFor(properties: Record<string, unknown>, results: Record<string, unknown> = {}): any {
    process.env.HOMEBRIDGE_PLUGIN_NAME = 'homebridge-example'
    const checker: any = new CheckHomebridgePlugin()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    checker.configSchema = {
      pluginAlias: 'Example',
      schema: { properties },
    }
    checker.createStorage = async () => {}
    checker.scenarios = []
    checker.runRealHomebridgeTest = async (scenario: any) => {
      checker.scenarios.push(scenario)
      return {
        success: true,
        pluginLoaded: true,
        logs: [],
        ...results[scenario.name] as object,
      }
    }
    return checker
  }
  const started = {
    findings: [
      { check: 'starts-with-settings', outcome: 'pass', message: '' },
    ],
  }
  const outcomes = (checker: any) => Object.fromEntries(checker.findings.map((x: any) => [x.check, x.outcome]))
  const address = {
    host: { type: 'string' },
    port: { type: 'integer' },
  }

  it('starts the plugin with good settings, and then once for each mistake', async () => {
    const checker = checkerFor({
      ...address,
      name: { type: 'string' },
      topic: { type: 'string' },
      mode: {
        type: 'string',
        enum: ['fast', 'slow'],
      },
      lights: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            url: { type: 'string' },
            name: { type: 'string' },
          },
        },
      },
    })
    await checker.runWithoutInternet(started)

    const good = {
      platform: 'Example',
      host: '192.168.1.100',
      port: 8080,
      name: 'test-value',
      topic: 'test-value',
      mode: 'fast',
      lights: [
        { url: 'https://api.example.com', name: 'test-value' },
      ],
    }
    // They run at the same moment, so a port of the plugin itself is another one in each start
    expect(checker.scenarios.map((x: any) => x.config)).toEqual([
      good,
      { ...good, host: 'not an address %%' },
      { ...good, port: 8100, host: '192.168.1.100:99999' },
      { ...good, port: 99999 },
      {
        ...good,
        port: 8140,
        lights: [
          { url: 'not an address %%', name: 'test-value' },
        ],
      },
      {
        ...good,
        port: 8160,
        lights: [
          { url: 'https://api.example.com:99999', name: 'test-value' },
        ],
      },
      { ...good, port: 8180, topic: 'not an address %%' },
    ])
    expect(outcomes(checker)).toEqual({
      'survives-network-failure': 'pass',
      'survives-wrong-settings': 'pass',
      'no-secrets-in-log': 'skipped',
      'no-made-up-state': 'skipped',
    })
  })

  it('reports a plugin that stops Homebridge without internet, only once', async () => {
    const checker = checkerFor(address, {
      'no internet': { success: false, error: 'RangeError: no' },
    })
    await checker.runWithoutInternet(started)

    expect(outcomes(checker)).toMatchObject({ 'survives-network-failure': 'problem', 'survives-wrong-settings': 'skipped' })
    expect(checker.detailedFailures).toMatchObject([
      { scenario: 'no internet' },
    ])
  })

  /** A plugin that stops Homebridge when `stops` says so. It gets the settings, and how many starts there were before. */
  function wrongSettings(properties: Record<string, unknown>, stops: (config: any, before: number) => boolean): any {
    const checker = checkerFor(properties)
    checker.runRealHomebridgeTest = async ({ config }: any) => {
      checker.scenarios.push(config)
      return stops(config, checker.scenarios.length - 1)
        ? { success: false, error: 'RangeError: no', logs: [] }
        : { success: true, pluginLoaded: true, logs: [] }
    }
    return checker
  }

  it('finds a wrong port that a wrong address hides, and says which setting it is', async () => {
    const checker = wrongSettings({
      mqtt: { type: 'object', properties: address },
    }, ({ mqtt }) => /^[\d.]+$/.test(mqtt.host) && mqtt.port > 65535)
    await checker.runWithoutInternet(started)

    expect(outcomes(checker)['survives-wrong-settings']).toBe('problem')
    expect(checker.findings.find((x: any) => x.check === 'survives-wrong-settings').message)
      .toBe('Runtime: Homebridge stops when `mqtt.port` is `99999` - RangeError: no')
    expect(checker.detailedFailures).toMatchObject([
      {
        wrongSettings: [
          {
            settings: [
              { setting: 'mqtt.port', value: 99999 },
            ],
            error: 'RangeError: no',
          },
        ],
      },
    ])
  })

  it('does not blame a setting when only the other starts were in the way', async () => {
    // Such as a port that the plugin always uses. The three starts after the good one are at the same moment
    const checker = wrongSettings(address, (_config, before) => before >= 1 && before <= 3)
    await checker.runWithoutInternet(started)

    expect(checker.scenarios).toHaveLength(7)
    expect(outcomes(checker)['survives-wrong-settings']).toBe('pass')
  })

  it('looks for the setting when a start with many wrong texts stops Homebridge', async () => {
    const texts = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [
      `text${i}`,
      { type: 'string' },
    ]))
    const checker = wrongSettings(texts, config => config.text17.includes('%%'))
    await checker.runWithoutInternet(started)

    expect(checker.detailedFailures[0].wrongSettings).toMatchObject([
      {
        settings: [
          { setting: 'text17', value: 'not an address %%' },
        ],
      },
    ])
  })

  it('has a limit for the number of starts, and still tries every mistake', async () => {
    const hosts = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [
      `ip${i}`,
      { type: 'string', default: '192.168.1.5' },
    ]))
    let atOnce = 0
    let most = 0
    const checker = wrongSettings(hosts, () => false)
    const run = checker.runRealHomebridgeTest
    checker.runRealHomebridgeTest = async (scenario: any) => {
      most = Math.max(most, ++atOnce)
      await new Promise(resolve => setTimeout(resolve, 1))
      atOnce--
      return await run(scenario)
    }
    await checker.runWithoutInternet(started)

    expect(checker.scenarios).toHaveLength(17)
    expect(most).toBe(8)
    expect(Object.keys(hosts).filter(x => !checker.scenarios.some((y: any) => y[x] !== '192.168.1.5'))).toEqual([])
  })

  it('gives each start its own port, folder and bridge, also at the same moment', async () => {
    process.env.HOMEBRIDGE_PLUGIN_NAME = 'homebridge-example'
    const checker: any = new CheckHomebridgePlugin()
    checker.storageRoot = mkdtempSync(join(tmpdir(), 'storage-'))
    checker.giveToPlugin = async () => {}
    const starts: any[] = []
    checker.startHomebridgeProcess = async (folder: string, _scenario: unknown, port: number) => {
      starts.push({ folder, port, username: JSON.parse(readFileSync(join(folder, 'config.json'), 'utf8')).bridge.username })
      return { success: true, logs: [] }
    }
    try {
      await Promise.all(Array.from({ length: 8 }, () => checker.runRealHomebridgeTest({ name: 'x' })))
    } finally {
      rmSync(checker.storageRoot, { recursive: true })
    }

    for (const key of ['folder', 'port', 'username']) {
      expect(new Set(starts.map(x => x[key])).size).toBe(8)
    }
  })

  it('has nothing to say when the plugin was never started', async () => {
    const checker = checkerFor(address)
    await checker.runWithoutInternet({ findings: [] })

    expect(checker.findings).toEqual([])
  })

  it('skips the checks when there are no settings to use', async () => {
    const checker = checkerFor(address)
    checker.configSchema.pluginType = 'accessory'
    await checker.runWithoutInternet(started)

    expect(new Set(Object.values(outcomes(checker)))).toEqual(new Set(['skipped']))
  })

  const login = (user: string) => Buffer.from(`${user}:FakeSecretpassword`).toString('base64')
  it.each([
    [
      ['STDOUT: Logged in as testuser@example.com\n'],
      'pass',
      '',
    ],
    [
      ['STDERR: { password: \'FakeSecretpassword\' }\n'],
      'problem',
      '`password`',
    ],
    [
      ['STDOUT: first\n\u001B[31mlogin with `FakeSecretpassword`\u001B[39m\nlast\n'],
      'problem',
      'in this line: `login with \'FakeSecretpassword\'`.',
    ],
    // One line in two parts
    [
      ['STDOUT: pass=FakeSec', 'STDOUT: retpassword&x=1\n'],
      'problem',
      '`password`',
    ],
    ...['a', 'ab', 'abc'].map(user => [
      [`STDOUT: Authorization: Basic ${login(user)}\n`],
      'problem',
      'web request',
    ] as const),
  ])('looks for the password in the log (%#)', async (logs, outcome, text) => {
    const checker = checkerFor({
      password: { type: 'string', default: '' },
    }, {
      'no internet': { logs },
    })
    await checker.runWithoutInternet(started)

    expect(outcomes(checker)['no-secrets-in-log']).toBe(outcome)
    expect(checker.findings.at(-1).message).toContain(text)
  })

  it.each([
    [
      { type: 'string', placeholder: 'mqtt://127.0.0.1:1883' },
      'mqtt://user:FakeSecretLoginInbroker@127.0.0.1:1883',
    ],
    [
      { type: 'string', default: 'http://192.168.1.50/data' },
      'http://user:FakeSecretLoginInbroker@192.168.1.50/data',
    ],
    [
      { type: 'string', default: 'rtsp://me:mine@camera.local/a@b' },
      'rtsp://user:FakeSecretLoginInbroker@camera.local/a@b',
    ],
    // Nobody has their own login in the address of a public service
    [
      { type: 'string', default: 'https://api.maker.io/v1' },
      undefined,
    ],
    [
      { type: 'string', default: '192.168.1.50' },
      undefined,
    ],
    [
      { type: 'string' },
      undefined,
    ],
    // We make up an address for this one
    [
      { type: 'string', format: 'uri' },
      undefined,
    ],
  ])('puts a login in an address of the home (%#)', async (broker, expected) => {
    const checker = checkerFor({
      mqtt: {
        type: 'object',
        properties: { broker },
      },
    }, {
      'a login in an address': {
        logs: [`STDERR: Could not connect to ${expected}\n`],
      },
    })
    await checker.runWithoutInternet(started)

    const scenario = checker.scenarios.find((x: any) => x.name === 'a login in an address')
    expect(scenario?.config.mqtt.broker).toBe(expected)
    expect(outcomes(checker)['no-secrets-in-log']).toBe(expected
      ? 'problem'
      : 'skipped')
    if (expected) {
      expect(checker.findings.at(-1).message).toContain('the password in the address of `broker`')
      expect(checker.findings.at(-1).message).toContain('so we tried that')
    }
  })

  it('does not report a login that the plugin can never use', async () => {
    const checker = checkerFor({
      url: { type: 'string', placeholder: 'http://192.168.1.5:8089' },
    }, {
      'a login in an address': {
        logs: ['STDOUT: Request cannot be constructed from a URL that includes credentials: http://user:FakeSecretLoginInurl@192.168.1.5:8089/\n'],
      },
    })
    await checker.runWithoutInternet(started)

    expect(checker.scenarios.at(-1).name).toBe('a login in an address')
    expect(outcomes(checker)['no-secrets-in-log']).toBe('pass')
  })

  const closed = { what: 'garage door', says: 'closed' }
  it.each([
    [
      'problem',
      'says "closed", but the plugin could not connect to `192.168.1.100:80`',
      {
        states: {
          count: 2,
          safe: [closed, closed],
        },
        unreached: ['192.168.1.100:80'],
      },
    ],
    // Such as a sensor for a routine, that never has a real door
    [
      'skipped',
      'can be virtual',
      {
        states: {
          count: 1,
          safe: [closed],
        },
        unreached: [],
      },
    ],
    [
      'pass',
      '',
      {
        states: { count: 1, safe: [] },
        unreached: ['192.168.1.100:80'],
      },
    ],
    [
      'skipped',
      'has no sensor',
      {
        states: { count: 0, safe: [] },
        unreached: ['192.168.1.100:80'],
      },
    ],
    [
      'skipped',
      'could not be read',
      {
        unreached: ['192.168.1.100:80'],
      },
    ],
    [
      'skipped',
      'could not be read',
      { success: false, error: 'no' },
    ],
  ])('looks for a state that the plugin cannot know: %s, %s', async (outcome, text, result) => {
    const checker = checkerFor(address, { 'no internet': result })
    await checker.runWithoutInternet(started)

    const [finding, ...more] = checker.findings.filter((x: any) => x.check === 'no-made-up-state')
    expect(finding.outcome).toBe(outcome)
    expect(finding.message).toContain(text)
    expect(more).toEqual([])
    expect(checker.scenarios.filter((x: any) => x.readStates).map((x: any) => x.name)).toEqual(['no internet'])
  })

  it('reads what the accessories say', async () => {
    const service = (iid: number, ...types: string[]) => ({
      characteristics: types.map((type, i) => ({ type, iid: iid + i, value: 0 })),
    })
    const values: Record<string, unknown> = {
      '1.10': { value: 0 }, // A contact sensor can be a signal that has nothing to do with a door
      '1.20': { status: -70402 }, // A smoke sensor that says it does not know
      '1.30': { value: 1 }, // A locked door
      '1.40': { value: 1 }, // A smoke sensor with smoke
      '1.50': { value: 0 }, // A leak sensor that says it does not work
      '1.51': { value: false },
      '1.60': { value: 0 }, // The same, in another way
      '1.61': { value: 1 },
      '1.70': { value: 0 }, // One that says it does work
      '1.71': { value: true },
      '1.72': { value: 0 },
    }
    const server = createServer((req, res) => {
      const url = new URL(req.url!, 'http://localhost')
      res.end(JSON.stringify(url.pathname === '/accessories'
        ? {
            accessories: [
              {
                aid: 1,
                services: [
                  service(2, '23'),
                  service(10, '6A'),
                  service(20, '76'),
                  service(30, '1D'),
                  service(40, '76'),
                  service(50, '70', '75'),
                  service(60, '70', '77'),
                  service(70, '69', '75', '77'),
                ],
              },
            ],
          }
        : {
            characteristics: url.searchParams.get('id')!.split(',').map(id => ({
              aid: 1,
              iid: Number(id.split('.')[1]),
              ...values[id] as object,
            })),
          }))
    })
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    const { port } = server.address() as AddressInfo
    try {
      expect(await checkerFor({}).readStates(port)).toEqual({
        count: 6,
        safe: [
          { what: 'lock', says: 'locked' },
          { what: 'carbon monoxide sensor', says: 'normal' },
        ],
      })
    } finally {
      server.closeAllConnections()
      await new Promise(done => server.close(done))
    }
    // Nothing answers any more
    expect(await checkerFor({}).readStates(port)).toBeUndefined()
  })

  it('does not report the same password again', async () => {
    const checker = checkerFor({
      password: { type: 'string' },
    }, {
      'no internet': {
        logs: ['STDOUT: FakeSecretpassword'],
      },
    })
    await checker.runWithoutInternet({
      findings: [
        ...started.findings,
        { check: 'no-secrets-in-log', outcome: 'problem', message: '' },
      ],
    })

    expect(Object.keys(outcomes(checker))).not.toContain('no-secrets-in-log')
  })

  it('turns on everything the plugin can write to the log', async () => {
    const checker = checkerFor({
      debug: { type: 'boolean', default: false },
      logging: {
        type: 'string',
        default: 'standard',
        oneOf: [
          { const: 'standard' },
          { const: 'debug' },
        ],
      },
    })
    await checker.runWithoutInternet(started)

    expect(checker.scenarios[0]).toMatchObject({
      debug: true,
      config: { debug: true, logging: 'debug' },
    })
    expect(checker.generateFullValidConfig()).toMatchObject({ debug: false, logging: 'standard' })
  })

  it('does not see the place of a key file as a secret, but does see a key', () => {
    process.env.HOMEBRIDGE_PLUGIN_NAME = 'homebridge-example'
    const checker: any = new CheckHomebridgePlugin()
    const valueWith = (more: object) => checker.getFullValueForProperty({ type: 'string', ...more }, 'privateKey')

    for (const place of [
      '/var/lib/homebridge/.ssh/id_ed25519',
      '~/.ssh/id_rsa',
      './key.pem',
      'C:\\keys\\key.pem',
    ]) {
      expect(valueWith({ placeholder: place })).toBe('test-api-key-12345')
      expect(valueWith({
        examples: [place],
      })).toBe(place)
    }
    for (const more of [
      {},
      { placeholder: 'Your key' },
      { placeholder: '-----BEGIN PRIVATE KEY-----' },
      {
        examples: ['abc/def'],
      },
      { description: 'Not in the log. See https://example.com/key.' },
    ]) {
      expect(valueWith(more)).toBe('FakeSecretprivateKey')
    }
  })
})

describe('keeping the plugin away from the checks', () => {
  function newChecker(): any {
    process.env.HOMEBRIDGE_PLUGIN_NAME = 'homebridge-example'
    return new CheckHomebridgePlugin()
  }

  it.each([
    'git+https://example.com/homebridge-example.git',
    'https://example.com/homebridge-example.tgz',
    'github:owner/homebridge-example',
    'owner/homebridge-example',
    'file:/homebridge-example',
    'npm:other@1.0.0',
    '--ignore-scripts=false',
    '@scope/../homebridge-example',
    '../homebridge-example',
    'homebridge-example other',
    '',
  ])('refuses something that is not the name of a package: "%s"', (name) => {
    process.env.HOMEBRIDGE_PLUGIN_NAME = name

    expect(() => new CheckHomebridgePlugin()).toThrow()
  })

  it.each(['homebridge-example', '@scope/homebridge-example', '@2qt2bestr8/homebridge-fritz.platform_2'])('accepts %s', (name) => {
    process.env.HOMEBRIDGE_PLUGIN_NAME = name

    expect(() => new CheckHomebridgePlugin()).not.toThrow()
  })

  it.each([
    ['homebridge-example', '1.0.0-beta.2', true],
    ['homebridge-other', '1.0.0', false],
    ['homebridge-example', 'invalid', false],
  ] as const)('checks the local archive for %s at %s without looking it up on npm', async (name, version, ok) => {
    const root = mkdtempSync(join(tmpdir(), 'preview-'))
    const archive = join(root, 'local.tgz')
    try {
      mkdirSync(join(root, 'package'))
      writeFileSync(join(root, 'package', 'package.json'), JSON.stringify({ name, version }))
      expect(spawnSync('tar', ['-czf', archive, '-C', root, 'package']).status).toBe(0)
      vi.stubEnv('HOMEBRIDGE_PLUGIN_TARBALL', archive)
      const checker = newChecker()
      checker.testPath = join(root, 'test-area')
      checker.npm = vi.fn()
      if (ok) {
        await checker.download()
        expect(checker.packageVersion).toBe(version)
        await checker.testNpmPackage()
        expect(checker.findings).toEqual([])
        vi.stubEnv('npm_config_offline', 'true')
        vi.stubEnv('npm_config_cache', join(root, 'cache'))
        const audit = await checker.lockDependencies()
        const lock = fs.readJsonSync(join(audit, 'package-lock.json'))
        expect(lock.packages[`node_modules/${name}`].version).toBe(version)
      } else {
        await expect(checker.download()).rejects.toThrow('local archive')
        expect(checker.packageVersion).toBe('')
      }
      expect(checker.npm).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reads and runs the version that npm calls the latest, whatever the plugin says', async () => {
    const checker = newChecker()
    const root = mkdtempSync(join(tmpdir(), 'download-'))
    const packed = join(root, 'packed', 'package')
    mkdirSync(packed, { recursive: true })
    writeFileSync(join(packed, 'package.json'), '{"version":"1.0.0"}')
    checker.testPath = join(root, 'test-area')
    mkdirSync(checker.testPath)
    checker.npm = vi.fn((args: string[]) => {
      if (args[0] === 'pack') {
        spawnSync('tar', [
          '-czf',
          join(checker.testPath, 'a.tgz'),
          '-C',
          join(root, 'packed'),
          'package',
        ])
      }
      return '2.0.0\n'
    })
    checker.waitForFile = vi.fn()
    try {
      await checker.download()
      await checker.testPackageJson()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }

    expect(checker.npm).toHaveBeenLastCalledWith(['pack', 'homebridge-example@2.0.0'])
    expect(checker.findings.map((x: any) => x.check)).toContain('licence')
    expect(checker.packageVersion).toBe('2.0.0')
  })

  describe('when npm lists a version before its file is there', () => {
    const url = 'https://registry.npmjs.org/homebridge-example/-/homebridge-example-2.0.0.tgz'

    function waiting(...statuses: number[]) {
      const checker = newChecker()
      checker.packageVersion = '2.0.0'
      checker.npm = vi.fn(() => `${url}\n`)
      vi.useFakeTimers()
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const fetched = vi.fn(async () => ({
        status: statuses.length > 1
          ? statuses.shift()
          : statuses[0],
      }))
      vi.stubGlobal('fetch', fetched)
      return { checker, fetched }
    }

    afterEach(() => {
      vi.useRealTimers()
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    })

    it('waits for the file', async () => {
      const { checker, fetched } = waiting(404, 404, 200)
      const done = checker.waitForFile()
      await vi.advanceTimersByTimeAsync(60 * 1000)
      await done

      expect(fetched).toHaveBeenCalledTimes(3)
      expect(fetched).toHaveBeenCalledWith(url, { method: 'HEAD' })
      expect(checker.findings).toEqual([])
    })

    it('does not blame the plugin when the file does not come', async () => {
      const { checker } = waiting(404)
      const done = expect(checker.waitForFile()).rejects.toThrow('Failed to install')
      await vi.advanceTimersByTimeAsync(11 * 60 * 1000)
      await done

      expect(checker.findings).toMatchObject([
        { check: 'installs', outcome: 'error' },
      ])
    })
  })

  it.each([
    ['npm error code E404', 'problem'],
    ['npm error code ENOTFOUND', 'error'],
  ])('only blames the plugin when npm does not have it: %s', (stderr, outcome) => {
    const checker = newChecker()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const bin = mkdtempSync(join(tmpdir(), 'npm-'))
    writeFileSync(join(bin, 'npm'), `#!/bin/sh\necho '${stderr}' >&2\nexit 1\n`, { mode: 0o755 })
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`)
    checker.testPath = bin
    try {
      expect(() => checker.npm(['view'])).toThrow('Failed to install')
    } finally {
      vi.unstubAllEnvs()
      vi.restoreAllMocks()
      rmSync(bin, { recursive: true, force: true })
    }

    expect(checker.findings).toMatchObject([
      { check: 'installs', outcome },
    ])
    expect(checker.failed).toEqual(['Installation: failed to install [1]'])
  })

  it('starts the plugin as another user, without the settings of the checks', () => {
    const { uid, gid, env } = newChecker().asPlugin({ HB_STORAGE_PATH: '/storage' })

    expect([uid, gid]).toEqual([1000, 1000])
    expect(Object.keys(env).toSorted()).toEqual(['HB_STORAGE_PATH', 'HOME', 'PATH'])
  })

  it('does not run the plugin when it would have the rights of the checks', async () => {
    const checker = newChecker()
    checker.install = vi.fn()

    await expect(checker.runPlugin()).rejects.toThrow('must start as root')
    expect(checker.install).not.toHaveBeenCalled()
  })

  it('only takes logs of the right shape, as the plugin can change them', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'monitor-logs-'))
    const request = { url: 'https://example.com', method: 'GET', scenario: 'full config' }
    try {
      writeFileSync(join(folder, 'http-requests.json'), JSON.stringify([
        request,
        null,
        'text',
        { url: {} },
      ]))
      writeFileSync(join(folder, 'http-requests-files.json'), '{"length": 1}')
      // Reading this would wait for ever
      spawnSync('mkfifo', [
        join(folder, 'http-requests-writes.json'),
      ])

      expect(await newChecker().readMonitorLogs(folder)).toEqual({
        httpRequests: [request],
        suspiciousFileAccess: [],
        diskWrites: [],
        unreached: [],
      })
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it.each([
    ['nothing', ''],
    ['something else', 'null'],
    ['a report without names', '{"initializer":true}'],
    ['names that are not text', '{"initializer":true,"names":[{}]}'],
  ])('does not take %s as the report of a plugin that loaded', (_name, output) => {
    expect(newChecker().parseLoadReport(output)).toBeNull()
  })
})

describe('load-plugin', () => {
  // Loads a plugin with this code the way the checks do, and returns what it reported
  function load(code: string, packageJson: Record<string, unknown> = {}): any {
    const folder = mkdtempSync(join(tmpdir(), 'load-plugin-'))
    try {
      mkdirSync(join(folder, 'dist'))
      writeFileSync(join(folder, 'package.json'), JSON.stringify({ main: 'dist/index.js', ...packageJson }))
      writeFileSync(join(folder, 'dist', 'index.js'), code)
      const { output } = spawnSync(process.execPath, [
        join(import.meta.dirname, 'load-plugin.ts'),
        folder,
      ], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
        timeout: 20000,
      })
      return output[3]
        ? JSON.parse(output[3])
        : null
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }

  it('reports the platform of a CommonJS plugin, also when it keeps a timer', () => {
    expect(load('setInterval(() => {}, 1000); module.exports = api => api.registerPlatform("homebridge-example", "Example", class {})'))
      .toEqual({
        initializer: true,
        names: ['homebridge-example', 'Example'],
      })
  })

  it('reports the platform of an ES module that is found through `exports`', () => {
    expect(load('export default api => api.registerPlatform("Example", class {})', {
      type: 'module',
      main: undefined,
      exports: {
        '.': {
          import: { types: './dist/index.d.ts', default: './dist/index.js' },
        },
      },
    })).toEqual({
      initializer: true,
      names: ['Example'],
    })
  })

  it('tells a plugin without an initializer apart from one that does not load', () => {
    expect(load('module.exports = {}')).toMatchObject({ initializer: false })
    expect(load('throw new Error("broken")')).toMatchObject({ initializer: null, error: 'broken' })
  })

  it('reports nothing when the plugin stops the process', () => {
    expect(load('process.exit(0)')).toBeNull()
  })
})
