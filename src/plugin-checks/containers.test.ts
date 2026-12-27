/* eslint-disable no-console */
import type { Docker, Step } from './containers.js'

import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runStep } from './containers.js'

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
  function run(step: Step, replace: Record<string, (args: string[]) => void> = {}): Promise<string | null> {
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
      runAllChecks: true,
      folder,
    }, docker)
  }

  const names = () => commands.map(x => x[0])
  const fail = () => {
    throw new Error('Command failed')
  }

  it('copies the results out after the container has stopped, and removes it', async () => {
    expect(await run('read')).toBe(join(folder, 'read.json'))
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
      'rm',
    ])
    expect(commands[1]).toEqual([
      'cp',
      join(folder, 'read.json'),
      'container-1:/results/read.json',
    ])
    expect(commands[0].filter(x => x.startsWith('-'))).toEqual(['--security-opt', '-e', '-e', '-e'])
    expect(JSON.stringify(commands)).not.toContain('secret')
  })

  it('still reads the results when the plugin did not pass', async () => {
    expect(await run('run', { start: fail })).toBe(join(folder, 'run.json'))
  })

  it.each(['start', 'stop', 'cp'])('has no results and removes the container when %s does not work', async (command) => {
    const result = await run('read', { [command]: fail, cp: fail })

    expect(result).toBeNull()
    expect(names().at(-1)).toBe('rm')
  })

  it('does not follow a link that was made in the container', async () => {
    expect(await run('read', {
      cp: args => symlinkSync('/etc/hosts', args[2]),
    })).toBeNull()
  })

  it('stops GitHub Actions from following commands that the plugin writes in the log', async () => {
    vi.stubEnv('GITHUB_ACTIONS', 'true')
    const written: string[] = []
    vi.mocked(console.log).mockImplementation(text => written.push(text))
    await run('run', {
      start: () => written.push('<the plugin>'),
    })

    const token = written[0].match(/^::stop-commands::(.{36})$/)?.[1]
    expect(token).toBeTruthy()
    expect(written).toEqual([`::stop-commands::${token}`, '<the plugin>', `\n::${token}::`])
  })
})
