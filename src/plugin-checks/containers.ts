/* eslint-disable no-console */
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join, relative, resolve, sep } from 'node:path'
import process from 'node:process'

import fs from 'fs-extra'

/**
 * - `read`: only reads the files of the plugin
 * - `run`: installs and starts the plugin. Then it starts it again on a network without internet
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

// Take one copy for both containers. Never give Docker a user-supplied path or mount the checkout.
export async function copyPackage(input: string, folder: string): Promise<string> {
  const file = await fs.realpath(resolve(input))
  const path = relative(await fs.realpath('.'), file)
  if (path.startsWith(`..${sep}`) || !file.endsWith('.tgz') || !(await fs.lstat(file)).isFile()) {
    throw new Error('package-path must be a .tgz file inside the working directory')
  }
  const copy = join(folder, 'plugin.tgz')
  await fs.copyFile(file, copy)
  // docker cp preserves the mode. The unprivileged node user needs to read it.
  await fs.chmod(copy, 0o644)
  return copy
}

/**
 * Runs one step of the checks in a new container, and returns the files with its results, with null for one that is not
 * there.
 *
 * The container shares no folder with this computer and gets no token. The results are copied out of it when it has
 * stopped, so nothing in it can change them any more.
 */
export async function runStep(
  step: Step,
  { image, plugin, folder, archive }: { image: string, plugin: string, folder: string, archive?: string },
  docker: Docker = runDocker,
): Promise<Array<string | null>> {
  const container = docker([
    'create',
    // Programs such as `sudo` cannot give the plugin more rights
    '--security-opt',
    'no-new-privileges',
    '-e',
    `CHECK_STEP=${step}`,
    '-e',
    `HOMEBRIDGE_PLUGIN_NAME=${plugin}`,
    ...(archive
      ? ['-e', 'HOMEBRIDGE_PLUGIN_TARBALL=/plugin.tgz']
      : []),
    image,
  ]).trim()

  // GitHub Actions follows commands in the log, and the plugin can write in it
  const token = randomUUID()
  const inActions = process.env.GITHUB_ACTIONS === 'true'

  /** Runs the container until it stops, and copies one file out of it. */
  const start = async (name: string, saveAs: string): Promise<string | null> => {
    const results = join(folder, saveAs)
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
    try {
      docker(['stop', '--time', '0', container])
      docker(['cp', `${container}:/results/${name}`, results])
      // Never follow a link that was made in the container
      return (await fs.lstat(results)).isFile()
        ? results
        : null
    } catch (e) {
      console.error(`Could not read the results as ${e instanceof Error
        ? e.message
        : String(e)}`)
      return null
    }
  }

  const files: Array<string | null> = []
  // Only made when it is needed
  let offline = ''

  try {
    if (archive) {
      docker(['cp', archive, `${container}:/plugin.tgz`])
    }
    if (step === 'run') {
      docker([
        'cp',
        join(folder, 'read.json'),
        `${container}:/results/read.json`,
      ])
    }
    files.push(await start('results.json', `${step}.json`))
    if (step === 'read' || !files[0]) {
      return files
    }

    // The container keeps its files, so nothing has to be installed again. It finds its own earlier results, and then
    // does the part without internet. It still has a network, as a home has one too when the internet is down
    const name = `offline-${randomUUID()}`
    docker([
      'network',
      'create',
      '--internal',
      name,
    ])
    offline = name
    docker([
      'network',
      'connect',
      offline,
      container,
    ])
    docker([
      'network',
      'disconnect',
      'bridge',
      container,
    ])
    files.push(await start('offline.json', 'offline.json'))
  } catch (e) {
    console.error(`The container did not work as ${e instanceof Error
      ? e.message
      : String(e)}`)
    files.push(null)
  } finally {
    docker([
      'rm',
      '--force',
      '--volumes',
      container,
    ])
    if (offline) {
      docker(['network', 'rm', offline])
    }
  }
  return files
}
