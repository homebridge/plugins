import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { afterEach, beforeEach, expect, it } from 'vitest'

let folder
const save = (name, text) => fs.writeFileSync(path.join(folder, name), text)
const read = name => fs.readFileSync(path.join(folder, name), 'utf8')

function pack() {
  return spawnSync('bash', [
    path.resolve(import.meta.dirname, 'pack-plugin.sh'),
    'plugin',
    'package',
  ], {
    cwd: folder,
    encoding: 'utf8',
    env: {
      ...process.env,
      GITHUB_OUTPUT: path.join(folder, 'output.txt'),
    },
  })
}

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-plugin-'))
  fs.mkdirSync(path.join(folder, 'plugin'))
  save('output.txt', '')
})
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }))

it.each([
  ['homebridge-example', '1.0.0', 'homebridge-example-1.0.0.tgz'],
  ['@example/homebridge-example', '2.0.0-beta.1', 'example-homebridge-example-2.0.0-beta.1.tgz'],
])('packs %s, also when its own script writes something', (name, version, file) => {
  save('plugin/package.json', JSON.stringify({
    name,
    version,
    // This does not stop `npm pack`, and a new plugin often still has it
    private: true,
    scripts: { prepack: 'echo plugin=other' },
  }))
  expect(pack().status).toBe(0)
  expect(read('output.txt')).toBe(`plugin=${name}\npackage=package/${file}\n`)
  expect(fs.existsSync(path.join(folder, 'package', file))).toBe(true)
  // The next build must not find it there
  expect(fs.readdirSync(path.join(folder, 'plugin'))).toEqual(['package.json'])
})

it('stops when the plugin cannot be packed, as without a package the published version would be checked', () => {
  expect(pack().status).not.toBe(0)
  expect(read('output.txt')).toBe('')
})
