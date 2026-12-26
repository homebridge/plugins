import { spawnSync } from 'node:child_process'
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
