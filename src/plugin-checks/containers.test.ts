/* eslint-disable no-console */
import type { Docker, Step } from './containers.js'

import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copyPackage, runStep } from './containers.js'

describe('runStep', () => {
  let folder: string
  let commands: string[][]

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'containers-'))
    commands = []
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  /** Docker with a container that saves results. `replace` changes what a command does. */
  function run(step: Step, replace: Record<string, (args: string[]) => void> = {}, archive?: string): Promise<Array<string | null>> {
    const docker: Docker = (args) => {
      commands.push(args)
      if (replace[args[0]]) {
        replace[args[0]](args)
      } else if (args[0] === 'cp' && args[1].startsWith('container-1:')) {
        writeFileSync(args[2], '{}')
      }
      return args[0] === 'create'
        ? 'container-1\n'
        : ''
    }
    return runStep(step, {
      image: 'check',
      plugin: 'homebridge-example',
      folder,
      archive,
    }, docker)
  }

  const names = () => commands.map(x => x[0])
  const fail = () => {
    throw new Error('Command failed')
  }

  it.each(['read', 'run'] as const)('copies the archive before starting the %s container', async (step) => {
    const archive = join(folder, 'plugin.tgz')
    await run(step, {}, archive)
    expect(commands[0]).toContain('HOMEBRIDGE_PLUGIN_TARBALL=/plugin.tgz')
    expect(commands[1]).toEqual(['cp', archive, 'container-1:/plugin.tgz'])
    expect(names().filter(name => name === 'create')).toHaveLength(1)
  })

  it('takes one snapshot and refuses a link outside the working directory', async () => {
    const input = mkdtempSync('input-')
    const candidate = join(input, 'candidate.tgz')
    try {
      writeFileSync(candidate, 'first')
      const copy = await copyPackage(candidate, folder)
      writeFileSync(candidate, 'second')
      expect(readFileSync(copy, 'utf8')).toBe('first')
      symlinkSync(copy, join(input, 'outside.tgz'))
      await expect(copyPackage(join(input, 'outside.tgz'), folder)).rejects.toThrow('package-path')
    } finally {
      rmSync(input, { recursive: true, force: true })
    }
  })

  it('copies the results out after the container has stopped, and removes it', async () => {
    expect(await run('read')).toEqual([
      join(folder, 'read.json'),
    ])
    expect(names()).toEqual(['create', 'start', 'stop', 'cp', 'rm'])
  })

  it('gives the container that runs the plugin what was read before, and nothing else from this computer', async () => {
    vi.stubEnv('INPUT_TOKEN', 'secret')
    await run('run')

    expect(names()).toEqual([
      'create',
      'cp',
      'start',
      'stop',
      'cp',
      'network',
      'network',
      'network',
      'start',
      'stop',
      'cp',
      'rm',
      'network',
    ])
    expect(commands[1]).toEqual([
      'cp',
      join(folder, 'read.json'),
      'container-1:/results/read.json',
    ])
    expect(commands[0].filter(x => x.startsWith('-'))).toEqual(['--security-opt', '-e', '-e'])
    expect(JSON.stringify(commands)).not.toContain('secret')
  })

  it('starts the same container again on a network without internet', async () => {
    expect(await run('run')).toEqual([
      join(folder, 'run.json'),
      join(folder, 'offline.json'),
    ])
    const network = commands.filter(x => x[0] === 'network')
    const name = network[0][3]
    expect(network).toEqual([
      [
        'network',
        'create',
        '--internal',
        name,
      ],
      [
        'network',
        'connect',
        name,
        'container-1',
      ],
      [
        'network',
        'disconnect',
        'bridge',
        'container-1',
      ],
      ['network', 'rm', name],
    ])
  })

  it('never starts it again when the internet is still there', async () => {
    expect(await run('run', {
      network: args => args[1] === 'disconnect' && fail(),
    })).toEqual([
      join(folder, 'run.json'),
      null,
    ])
    expect(names().filter(x => x === 'start')).toHaveLength(1)
    expect(commands.at(-1)?.slice(0, 2)).toEqual(['network', 'rm'])
  })

  it('still reads the results when the plugin did not pass', async () => {
    expect(await run('run', { start: fail })).toEqual([
      join(folder, 'run.json'),
      join(folder, 'offline.json'),
    ])
  })

  it.each(['start', 'stop', 'cp'])('has no results and removes the container when %s does not work', async (command) => {
    const result = await run('read', { [command]: fail, cp: fail })

    expect(result).toEqual([null])
    expect(names().at(-1)).toBe('rm')
  })

  it('does not follow a link that was made in the container', async () => {
    expect(await run('read', {
      cp: args => symlinkSync('/etc/hosts', args[2]),
    })).toEqual([null])
  })

  it('stops GitHub Actions from following commands that the plugin writes in the log', async () => {
    vi.stubEnv('GITHUB_ACTIONS', 'true')
    const written: string[] = []
    vi.mocked(console.log).mockImplementation(text => written.push(text))
    await run('read', {
      start: () => written.push('<the plugin>'),
    })

    const token = written[0].match(/^::stop-commands::(.{36})$/)?.[1]
    expect(token).toBeTruthy()
    expect(written).toEqual([`::stop-commands::${token}`, '<the plugin>', `\n::${token}::`])
  })
})
