import childProcess, { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

import { request } from 'undici'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CheckHomebridgePlugin } from './index.ts'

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
  // The manual review flags for a plugin with this source code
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

describe('disk write monitor', () => {
  // Runs a snippet under the runtime monitor script (as Homebridge is run in the checks)
  // and returns the paths it reported as written outside the storage directory, once
  // each, as the checker reports them (appendFileSync also goes through writeFileSync).
  function reportedWrites(snippet: string): string[] {
    process.env.HOMEBRIDGE_PLUGIN_NAME = 'homebridge-example'
    const checker: any = new CheckHomebridgePlugin()
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'disk-monitor-')))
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

describe('the findings for the three levels', () => {
  function checkerFor(files: Record<string, unknown> = {}): { checker: any, outcomes: () => Record<string, string>, clean: () => void } {
    process.env.HOMEBRIDGE_PLUGIN_NAME = 'homebridge-example'
    const checker: any = new CheckHomebridgePlugin()
    const root = mkdtempSync(join(tmpdir(), 'findings-'))
    const pluginPath = join(root, 'node_modules', 'homebridge-example')
    mkdirSync(pluginPath, { recursive: true })
    for (const [name, content] of Object.entries(files)) {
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
    checker.runAllChecks = true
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
    checker.runAllChecks = true
    checker.findRepository({ repository: url })

    expect(checker.gitHubRepo).toBe('')
    expect(outcomes()).toEqual({ 'source-public': 'problem' })
  })

  it('does not use the repository field for the Verified checks', () => {
    const { checker, clean } = checkerFor()
    clean()
    checker.findRepository({ repository: 'owner/homebridge-example' })

    expect(checker.gitHubRepo).toBe('')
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

  it('says that a website did not answer, instead of blaming the plugin', async () => {
    const { checker, outcomes, clean } = checkerFor()
    clean()
    vi.mocked(request).mockRejectedValue(new Error('no answer'))
    await checker.validateNodeVersion('^22')

    expect(outcomes()).toEqual({ 'node-versions': 'error' })
    expect(checker.failed).toHaveLength(1)
  })

  it('only starts Homebridge after a problem when every result is needed', async () => {
    for (const all of [false, true]) {
      const { checker, clean } = checkerFor()
      clean()
      const skipped = [
        'createTestArea',
        'install',
        'testPackageJson',
        'testNpmPackage',
        'testConfigSchema',
        'testDependencies',
        'testSecurityVulnerabilities',
        'testCodeSafety',
        'testPermissions',
      ]
      skipped.forEach(name => checker[name] = async () => {})
      checker.testRuntimeBehavior = vi.fn()
      checker.configSchema = { pluginAlias: 'Example' }
      checker.failed = ['Package JSON: `homepage` missing']
      checker.runAllChecks = all
      await checker.runAllTests()

      expect(checker.testRuntimeBehavior).toHaveBeenCalledTimes(all ? 1 : 0)
    }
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
