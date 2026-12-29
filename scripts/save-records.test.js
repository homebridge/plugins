import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it } from 'vitest'

let folder
const git = (...args) => execFileSync('git', args, { cwd: folder, encoding: 'utf8', stdio: 'pipe' })

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'save-records-'))
  fs.mkdirSync(path.join(folder, 'scripts'))
  fs.mkdirSync(path.join(folder, 'assets'))
  fs.writeFileSync(path.join(folder, 'assets/list.json'), '{}')
  fs.writeFileSync(path.join(folder, 'scripts/sort-json-files.js'), '')
  fs.writeFileSync(path.join(folder, 'scripts/plugin-records.js'), `
    require('node:fs').writeFileSync('program.json', '{}')
    process.exit(Number(process.argv[2]))
  `)
  git('init', '-q', '-b', 'latest')
  git('add', '-A')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'test')
  git('clone', '-q', '--bare', '.', 'origin.git')
  git('remote', 'add', 'origin', path.join(folder, 'origin.git'))
})
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }))

it.each([
  [
    'saves the change',
    0,
    0,
    'check: homebridge-example',
  ],
  [
    'saves nothing after a refusal, which is a result too',
    3,
    0,
    'test',
  ],
  [
    'fails after an unexpected error',
    1,
    1,
    'test',
  ],
])('%s', (_, code, status, subject) => {
  const script = path.resolve(import.meta.dirname, 'save-records.sh')
  const result = spawnSync('bash', [
    script,
    'check: homebridge-example',
    'Body',
    String(code),
  ], { cwd: folder })
  expect(result.status).toBe(status)
  expect(git('--git-dir=origin.git', 'log', '-1', '--format=%s', 'latest').trim()).toBe(subject)
})
