/* eslint-disable no-console */
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import process from 'node:process'

import fs from 'fs-extra'

/**
 * - `read`: only reads the files of the plugin
 * - `run`: installs and starts the plugin
 */
export type Step = 'read' | 'run'

// Far more than the longest check so far, which took under 5 minutes
const TIME_LIMIT = 30 * 60 * 1000

/** The Docker commands, so the tests can replace them. */
export type Docker = (args: string[], options?: { show?: boolean, timeout?: number }) => string

const runDocker: Docker = (args, { show, timeout } = {}) => execFileSync('docker', args, {
  encoding: 'utf8',
  stdio: show
    ? 'inherit'
    : ['ignore', 'pipe', 'inherit'],
  timeout,
}) ?? ''

/**
 * Runs one step of the checks in a new container, and returns the file with its results, or null when there are none.
 *
 * The container shares no folder with this computer and gets no token. The results are copied out of it when it has
 * stopped, so nothing in it can change them any more.
 */
export async function runStep(
  step: Step,
  { image, plugin, runAllChecks, folder }: { image: string, plugin: string, runAllChecks: boolean, folder: string },
  docker: Docker = runDocker,
): Promise<string | null> {
  const container = docker([
    'create',
    // Programs such as `sudo` cannot give the plugin more rights
    '--security-opt',
    'no-new-privileges',
    '-e',
    `CHECK_STEP=${step}`,
    '-e',
    `HOMEBRIDGE_PLUGIN_NAME=${plugin}`,
    '-e',
    `RUN_ALL_CHECKS=${runAllChecks}`,
    image,
  ]).trim()

  // GitHub Actions follows commands in the log, and the plugin can write in it
  const token = randomUUID()
  const inActions = process.env.GITHUB_ACTIONS === 'true'
  const results = join(folder, `${step}.json`)

  try {
    if (step === 'run') {
      docker([
        'cp',
        join(folder, 'read.json'),
        `${container}:/results/read.json`,
      ])
    }
    if (inActions) {
      console.log(`::stop-commands::${token}`)
    }
    try {
      docker(['start', '--attach', container], { show: true, timeout: TIME_LIMIT })
    } catch (e) {
      // It also stops with an error when the plugin did not pass, so there can still be results
      console.error(`Failed to test plugin as ${e instanceof Error
        ? e.message
        : String(e)}`)
    } finally {
      if (inActions) {
        console.log(`\n::${token}::`)
      }
    }
    docker(['stop', '--time', '0', container])
    docker(['cp', `${container}:/results/results.json`, results])
    // Never follow a link that was made in the container
    return (await fs.lstat(results)).isFile()
      ? results
      : null
  } catch (e) {
    console.error(`Could not read the results as ${e instanceof Error
      ? e.message
      : String(e)}`)
    return null
  } finally {
    docker([
      'rm',
      '--force',
      '--volumes',
      container,
    ])
  }
}
