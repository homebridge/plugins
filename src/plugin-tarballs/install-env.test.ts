import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { getInstallEnv } from './install-env.js'

describe('installing a plugin for its bundle', () => {
  let folder: string
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'install-env-'))
  })
  afterEach(() => rmSync(folder, { recursive: true, force: true }))

  const makeRepo = (name: string, files: Record<string, string>) => {
    const repo = join(folder, name)
    mkdirSync(repo)
    for (const [file, text] of Object.entries(files)) {
      writeFileSync(join(repo, file), text)
      chmodSync(join(repo, file), 0o755)
    }
    for (const args of [
      ['init', '-q'],
      ['add', '-A'],
      [
        '-c',
        'user.name=test',
        '-c',
        'user.email=test@example.com',
        'commit',
        '-qm',
        'test',
      ],
    ]) {
      execFileSync('git', args, { cwd: repo })
    }
    return `git+file://${repo}`
  }

  it('runs no code of a dependency from git', () => {
    const marker = join(folder, 'marker')
    const inner = makeRepo('inner', {
      'package.json': JSON.stringify({ name: 'inner', version: '1.0.0' }),
    })
    // npm prepares this one with its own settings, and those say which program is git
    const dependency = makeRepo('dependency', {
      '.npmrc': 'git=./git.sh',
      'git.sh': `#!/bin/sh\ntouch '${marker}'\nexec git "$@"\n`,
      'package.json': JSON.stringify({
        name: 'dependency',
        version: '1.0.0',
        scripts: { prepare: 'true' },
        devDependencies: { inner },
      }),
    })
    const target = join(folder, 'target')
    mkdirSync(target)
    writeFileSync(join(target, 'package.json'), JSON.stringify({
      private: true,
      dependencies: { dependency },
    }))

    try {
      execFileSync('npm', ['install', '--omit=dev'], {
        cwd: target,
        env: getInstallEnv(process.env),
        stdio: 'pipe',
      })
    } catch {
      // npm refuses it, and then the plugin has no bundle
    }
    expect(existsSync(marker)).toBe(false)
  }, 60_000)

  it('does not give the token to npm', () => {
    expect(getInstallEnv({ PATH: '/bin', GITHUB_TOKEN: 'secret' })).toMatchObject({ PATH: '/bin' })
    expect(Object.values(getInstallEnv({ GITHUB_TOKEN: 'secret' }))).not.toContain('secret')
  })
})
