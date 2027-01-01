/**
 * Checks the Homebridge plugin in two Docker containers, one for each `CHECK_STEP`:
 *
 * - `read` unpacks the plugin and only reads its files. It never runs anything from the plugin, so the plugin cannot
 *   change what is found, or hide something with an install script
 * - `run` installs and starts the plugin. The plugin's code runs as a user without any rights, so it cannot reach this
 *   script or the results. It can still lie about itself, for example in its log. The same container is then started
 *   once more without internet. It knows that from its first results, which are still there
 *
 * The action puts the results of both together (see `../containers.ts`)
 */

/* eslint-disable no-console */
import type { ChildProcess } from 'node:child_process'

import type { CheckId, Finding, Outcome } from './findings.js'
import type { LoadReport } from './load-plugin.js'
import type { Mistake } from './wrong-settings.js'

import { Buffer } from 'node:buffer'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

import fs from 'fs-extra'
import { prerelease, satisfies, valid } from 'semver'
import { request } from 'undici'

import { findChangingIds } from './accessory-ids.js'
import { findPayment, isProgram, isScrambled, notFromNpm } from './open-and-free.js'
import { withoutReferences } from './references.js'
import { findMistakes, makeMistakes, TEST_VALUE } from './wrong-settings.js'

const __dirname = import.meta.dirname
const require = createRequire(import.meta.url)

const RE_ENCODED_AT = /%40/g
// A whole line of it, so that a `//` inside a text such as a web address stays. A line with `${` can be code in a text
const RE_COMMENT_LINE = /^[ \t]*\/\/(?!.*\$\{).*$/gm
// Node never runs TypeScript from `node_modules`
const RE_TS_TEST = /\.(?:spec|test)\.[cm]?tsx?$/
const RE_EVAL = /\beval\s*\(/
// With or without `new`, as both make a function out of a text
const RE_FUNCTION_CTOR = /(?<![\w$.#])Function\s*\(/
// Not `this.require()` or `require(id) {`: a plugin may give its own function that name
const RE_DYNAMIC_REQUIRE = /(?:\bmodule\.|(?<![\w$.]))require\s*\((?!\s*['")])[^)]+\)(?!\s*\{)/
const RE_EXEC_UNSAFE = /child_process\.(?:exec|execSync)\s*\([^'"]/
const RE_SSH_DIR = /\.ssh[/\\]/
const RE_AWS_DIR = /\.aws[/\\]/
const RE_SSH_KEY = /\bid_(?:rsa|dsa|ecdsa|ed25519)\b/
// Only places where a computer keeps its keys. The words "private key" alone say nothing: many plugins make a key of
// their own to talk to a device, or name it in a list of things to keep out of the log
const RE_SYSTEM_KEYS = /\/etc\/(?:ssh|ssl\/private)\b|\.gnupg[/\\]/
// An `.env` file, not the `env` property of an object such as `process.env` or `import.meta.env`, and not `...env`
const RE_DOT_ENV = /(?<![\w$)\]?]|\.\.)\.env(?![\w$])/
const RE_ETC_PASSWD = /\/etc\/(?:passwd|shadow)\b/
const RE_GITHUB_REPOSITORY = /^(?:github:|(?:.*[/@])?(?:www\.)?github\.com[/:])?([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/#].*)?$/
const RE_LICENCE_FILE = /^(?:licen[cs]e|copying)\b/i
const RE_NOT_ON_NPM = /\b(?:E404|ETARGET|ENOVERSIONS)\b/
// What a Bluetooth library says when the computer has no Bluetooth at all
const RE_NO_BLUETOOTH = /\bEAFNOSUPPORT\b/
const RE_CODE_FILE = /\.[cm]?js$/
// The settings page and the tests of a plugin make no accessories
const RE_NO_ACCESSORIES = /(?:^|\/)(?:homebridge-ui|public|tests?|__tests__|scripts|examples?)\/|\.(?:spec|test)\./
const RE_SOURCE_FILE = /\.(?:[cm]?[jt]s|json)$/
// A name on npm. Anything else, such as a link to a git repository, could make npm run code
const RE_PACKAGE_NAME = /^(?:@[a-z\d~][\w.~-]*\/)?[a-z\d~][\w.~-]*$/i
const RE_EXIT_CODE = /Code: (\d+)/
const RE_SECRET_NAME = /pass(?:word|wd|code|phrase)?$|token$|secret$|(?:api|access|private)_?key$/i
// The place of a file, such as `/var/lib/homebridge/key.pem`
const RE_FILE_PLACE = /^(?:~|\.{1,2}|[a-z]:)?[\\/].*[\\/.]\w/i
const RE_DEBUG_NAME = /debug|verbose/i
// An address that can have a login in it, such as `mqtt://user:password@192.168.1.10`
const RE_LOGIN_ADDRESS = /^((?:https?|wss?|mqtts?|rtsps?|tcp):\/\/)(?:[^/@]*@)?([^/:]+)/i
// A computer in the home, or an example. Nobody has their own login in the address of a public service
const RE_HOME_ADDRESS = /^(?:[\w-]+|(?:.+\.)?example\.(?:com|org|net)|.+\.(?:local|lan|home)|(?:127|10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\..+)$/i
// Asked by plugins that look for a new version of themselves. This says nothing about the device
const RE_UPDATE_ADDRESS = /(?:^|\.)(?:npmjs\.org|github\.com|githubusercontent\.com)$/

/**
 * The states that tell people that all is safe, with their short number in HomeKit. Not contact sensors, as plugins also
 * use them as a signal, such as for an event in a calendar. The code review looks at those on a real door.
 */
const SAFE_STATES = [
  {
    type: '70',
    safe: 0,
    what: 'leak sensor',
    says: 'no leak',
  },
  {
    type: '76',
    safe: 0,
    what: 'smoke sensor',
    says: 'no smoke',
  },
  {
    type: '69',
    safe: 0,
    what: 'carbon monoxide sensor',
    says: 'normal',
  },
  {
    type: '92',
    safe: 0,
    what: 'carbon dioxide sensor',
    says: 'normal',
  },
  {
    type: '1D',
    safe: 1,
    what: 'lock',
    says: 'locked',
  },
  {
    type: 'E',
    safe: 1,
    what: 'garage door',
    says: 'closed',
  },
]
const STATUS_ACTIVE = '75'
const STATUS_FAULT = '77'

interface PackageJSON {
  name?: string
  version?: string
  homepage?: string
  bugs?: {
    url?: string
  }
  repository?: string | {
    url?: string
    directory?: string
  }
  keywords?: string[]
  scripts?: Record<string, string>
  engines?: {
    node?: string
    homebridge?: string
  }
  os?: unknown
  license?: unknown
  licenses?: unknown
  main?: string
  exports?: string | Record<string, any>
  type?: string
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
  bundledDependencies?: string[] | boolean
  bundleDependencies?: string[] | boolean
}

interface NodeVersion {
  version: string
}

interface NPMPackageInfo {
  'dist-tags': {
    latest: string
  }
  'versions': Record<string, {
    deprecated?: string
    // npm makes the proof itself, so a plugin cannot only say that it has it
    dist?: {
      attestations?: {
        provenance?: object
      }
    }
  }>
  // When each version was published. It also has `created` and `modified`
  'time'?: Record<string, string>
}

interface ConfigSchema {
  pluginAlias?: string
  pluginType?: string
  schema?: {
    properties?: {
      name?: Record<string, any>
      [key: string]: any
    }
    required?: string[]
    [key: string]: any
  }
}

interface TestResults {
  failed: string[]
  passed: string[]
  manualReview: string[]
  version: string
  detailedFailures?: DetailedFailure[]
  httpRequests?: HttpRequest[]
  // The same results for the report, see `findings.ts`
  findings: Finding[]
  pluginAlias: string
  // What the step that runs the plugin needs. It must not read this from files the plugin could have changed
  configSchema: ConfigSchema | null
  // `os` of the package.json. Empty when it has none
  supportedSystems: string[]
  supportedProcessors: string[]
  // Which GitHub repository the action should check. The checks themselves run
  // outside this container, so no token is ever handed to the plugin's code
  gitHub?: {
    author: string
    repo: string
    directory: string
    npmVersion: string
  }
}

interface DetailedFailure {
  message: string
  config?: any
  scenario?: string
  isRuntimeFailure?: boolean
  isNetworkResilienceTest?: boolean
  // Each mistake that stopped Homebridge, or more than one when it only stops with these together
  wrongSettings?: Array<{ settings: Array<Pick<Mistake, 'setting' | 'value' | 'why'>>, error: string }>
}

interface RuntimeTestScenario {
  name: string
  config?: any
  expectStartup: boolean
  description: string
  // Which check it is for, when it is not one of the two about starting
  check?: 'survives-network-failure'
  debug?: boolean
  // Ask Homebridge what the accessories say, just before it stops
  readStates?: boolean
  expectPluginToLoad?: boolean
}

/** What one sensor, lock or garage door says. */
interface SafeState {
  what: string
  says: string
}

interface HomebridgeConfig {
  bridge: {
    name: string
    username: string
    port: number
    pin: string
  }
  accessories: any[]
  platforms: any[]
}

interface TestResult {
  success: boolean
  error?: string
  logs: string[]
  duration: number
  httpRequests?: HttpRequest[]
  pluginLoaded?: boolean
  suspiciousFileAccess?: any[]
  diskWrites?: any[]
  // Which of the accessories say that all is safe. Without it, Homebridge gave no answer
  states?: { count: number, safe: SafeState[] }
  // Where it could not connect to
  unreached?: string[]
}

interface CodePattern {
  check: CheckId
  pattern: RegExp
  message: string
  severity: string
}

interface HttpRequest {
  url: string
  method: string
  timestamp: string
  scenario: string
}

/** `os` or `cpu` of a package.json: a list of names, or of names with a `!` before them for what does not work. */
export function supports(list: string[], name: string): boolean {
  return !list.includes(`!${name}`) && (list.includes(name) || list.every(x => x.startsWith('!')))
}

// What users only read in the settings screen. A `default` is not one, as the plugin uses that value
const TEXT_KEYS = new Set([
  'title',
  'description',
  'placeholder',
  'examples',
  'help',
  'helpvalue',
])

/** The settings screen without its texts, as an example such as `/home/pi/.ssh/id_rsa` opens no file. */
function withoutTexts(schema: string): string {
  try {
    return JSON.stringify(JSON.parse(schema), (key, value) => TEXT_KEYS.has(key) && (typeof value === 'string' || Array.isArray(value))
      ? undefined
      : value)
  } catch {
    return schema
  }
}

export class CheckHomebridgePlugin {
  private static readonly CONSTANTS = {
    TEST_VALUE,
    // The start of every password and key in the settings, to find them in the log
    FAKE_SECRET: 'FakeSecret',
    // How many times Homebridge starts at the same moment, each time with another mistake in the settings
    STARTS_AT_ONCE: 8,
    // Only a few plugins have more mistakes to try. The rest then goes together in the last start
    MAX_STARTS: 16,
    URLS: {
      NODE_DIST: 'https://nodejs.org/dist/index.json',
      NPM_REGISTRY: 'https://registry.npmjs.org',
    },
    HEADERS: {
      USER_AGENT: 'Homebridge Plugin Checks',
      NPM_ACCEPT: 'application/vnd.npm.install-v1+json',
    },
    // The Node versions a plugin must support, as listed on the wiki page Certified-by-Homebridge
    NODE_MAJORS: [22, 24, 26],
    // A dependency from git can run code even with `--ignore-scripts`
    NPM_WITHOUT_CODE: ['--ignore-scripts', '--allow-git=none'],
    REQUIRED_KEYWORD: 'homebridge-plugin',
    TRANSPORT_KEYWORDS: ['supports-hap', 'supports-matter'],
    FORBIDDEN_SCRIPTS: ['preinstall', 'install', 'postinstall'],
    REQUIRED_PLUGIN_TYPE: 'platform',
    FORBIDDEN_DEPENDENCIES: ['homebridge', 'hap-nodejs'],
    RESULTS_PATH: '/results/results.json',
    OFFLINE_RESULTS_PATH: '/results/offline.json',
    // The results of the `read` step, for the `run` step
    INPUT_PATH: '/results/read.json',
    // The `node` user of the Docker image
    PLUGIN_USER: { uid: 1000, gid: 1000 },
    PLUGIN_HOME: '/home/node',
    RUNTIME_TEST_TIMEOUT: 60000, // 60 seconds for real Homebridge (to catch restart loops)
    HOMEBRIDGE_STARTUP_TIMEOUT: 30000, // 30 seconds to allow plugins to fully initialize
    // Base port for test instances. Linux gives the ports from 32768 to outgoing connections, such as those of npm, so
    // a port in that range can be in use
    HOMEBRIDGE_PORT_BASE: 21826,
    // How long to look for the IDs of accessories. The largest plugin so far takes less than a second
    READ_IDS_TIMEOUT: 10000,
    OLD_AFTER: 365 * 24 * 60 * 60 * 1000,
    GRACEFUL_SHUTDOWN_TIMEOUT: 12000, // 12 seconds for a clean exit after SIGTERM
  } as const

  private failed: string[] = []
  private passed: string[] = []
  private manualReview: string[] = []
  private findings: Finding[] = []
  private detailedFailures: DetailedFailure[] = []
  private readonly packageName: string
  private packageVersion = ''
  private readonly archive = process.env.HOMEBRIDGE_PLUGIN_TARBALL
  private npmLatestVersion = ''
  private testPath = ''
  // Only this script can add or replace folders in here, so a plugin cannot redirect what is written
  private storageRoot = ''
  private gitHubRepo = ''
  private gitHubAuthor = ''
  private gitHubDirectory = ''
  private configSchema: ConfigSchema | null = null
  private supportedSystems: string[] = []
  private supportedProcessors: string[] = []
  private allHttpRequests: HttpRequest[] = []
  // Dedupe out-of-storage disk write findings across runtime scenarios.
  private readonly diskWritePaths = new Set<string>()
  private homebridgeInstalled = false
  private lastTestId = 0
  private resultsPath: string = CheckHomebridgePlugin.CONSTANTS.RESULTS_PATH
  // Each password or key of the settings that was found in the log, with the line it was in
  private readonly secretsInLog = new Map<string, string>()

  constructor() {
    const pluginName = process.env.HOMEBRIDGE_PLUGIN_NAME
    if (!pluginName) {
      throw new Error('HOMEBRIDGE_PLUGIN_NAME environment variable is required')
    }
    if (!RE_PACKAGE_NAME.test(pluginName)) {
      throw new Error(`\`${pluginName}\` is not the name of a package on npm`)
    }
    this.packageName = pluginName
  }

  private pass(check: CheckId, message: string): void {
    this.passed.push(message)
    this.note(check, 'pass', message)
  }

  private fail(check: CheckId, message: string): void {
    this.failed.push(message)
    this.note(check, 'problem', message)
  }

  private review(check: CheckId, message: string, where?: string[]): void {
    this.manualReview.push(message)
    this.note(check, 'problem', message, where)
  }

  /** The check itself did not work, so this says nothing about the plugin. */
  private couldNotCheck(check: CheckId, message: string): void {
    this.failed.push(message)
    this.note(check, 'error', message)
  }

  /**
   * The plugin needs something that the computer with these checks does not have. This does not stop the plugin.
   */
  private cannotRunHere(message: string, reason: string, explanation: string): void {
    this.failed.push(message)
    this.note('runs-here', 'problem', `${explanation} So the plugin was not started. We look at this part when we read the code`, [reason])
  }

  /** What the report uses. The other lists are only for the log. */
  private note(check: CheckId, outcome: Outcome, message: string, where?: string[]): void {
    this.findings.push({
      check,
      outcome,
      message,
      ...(where && {
        where: [
          ...new Set(where),
        ].toSorted(),
      }),
    })
  }

  async start(): Promise<void> {
    try {
      if (process.env.CHECK_STEP === 'read') {
        await this.readPlugin()
      } else if (process.env.CHECK_STEP === 'run') {
        await this.runPlugin()
      } else {
        throw new Error('CHECK_STEP must be `read` or `run`')
      }
    } catch (e) {
      console.error(e)
      this.failed.push(this.handleError(e))
    }

    await this.saveResults()

    // Display results if in debug mode
    if (process.env.DEBUG) {
      this.displayResults()
    }

    // Display HTTP requests summary
    this.displayHttpRequestSummary()

    process.exit(this.failed.length ? 1 : 0)
  }

  /** Nothing in this step may run code from the plugin or its dependencies. */
  private async readPlugin(): Promise<void> {
    const tests = [
      {
        name: 'Created Test Area',
        method: () => this.createTestArea(),
      },
      {
        name: this.archive ? 'Read Local Plugin' : 'Downloaded Plugin',
        method: () => this.download(),
      },
      {
        name: 'Tested Package JSON',
        method: () => this.testPackageJson(),
      },
      {
        name: this.archive ? 'Skipped published npm metadata' : 'Tested NPM Package',
        method: () => this.testNpmPackage(),
      },
      {
        name: 'Tested Config Schema',
        method: () => this.testConfigSchema(),
      },
      {
        name: 'Tested Dependencies',
        method: () => this.testDependencies(),
      },
      {
        name: 'Tested Security Vulnerabilities',
        method: () => this.testSecurityVulnerabilities(),
      },
      {
        name: 'Tested Code Safety',
        method: () => this.testCodeSafety(),
      },
      {
        name: 'Read Accessory IDs',
        method: () => this.readAccessoryIds(),
      },
      {
        name: 'Tested Open And Free',
        method: () => this.testOpenAndFree(),
      },
      {
        name: 'Tested Permissions',
        method: () => this.testPermissions(),
      },
    ]

    for (const test of tests) {
      await test.method()
      console.log(test.name, this.failed.length)
    }
  }

  private async runPlugin(): Promise<void> {
    if (process.getuid?.() !== 0) {
      throw new Error('This step must start as root, so that the plugin can run as another user')
    }

    const read = await fs.readJson(CheckHomebridgePlugin.CONSTANTS.INPUT_PATH) as TestResults
    this.packageVersion = read.version
    this.configSchema = read.configSchema
    this.supportedSystems = read.supportedSystems
    this.supportedProcessors = read.supportedProcessors

    if (await fs.pathExists(CheckHomebridgePlugin.CONSTANTS.RESULTS_PATH)) {
      this.resultsPath = CheckHomebridgePlugin.CONSTANTS.OFFLINE_RESULTS_PATH
      await this.runWithoutInternet(await fs.readJson(CheckHomebridgePlugin.CONSTANTS.RESULTS_PATH))
      return
    }

    await this.createTestArea()
    await this.install()
    console.log('Installed Plugin', this.failed.length)
    const canRun = await this.testPluginLoads()
    console.log('Loaded Plugin', this.failed.length)
    if (!canRun) {
      return
    }
    this.note('runs-here', 'pass', 'Runtime: the plugin can run on the computer that does these checks')

    // Also after a problem, so the author sees every problem at once. Without `pluginAlias` there is nothing to start
    const failures = read.failed.length + this.failed.length
    if (failures === 0 || this.configSchema?.pluginAlias) {
      console.log('Proceeding with runtime testing...')
      await this.testRuntimeBehavior()
      console.log('Tested Runtime Behavior', this.failed.length)
    } else {
      console.log(`Skipping runtime tests due to ${failures} earlier test failures`)
    }
  }

  /** The container was started again, now on a network without internet. The plugin is still installed. */
  private async runWithoutInternet({ findings }: TestResults): Promise<void> {
    // It could not be installed or started at all, and the first results say why
    if (!findings.some(x => x.check === 'starts-with-settings')) {
      return
    }
    this.testPath = resolve(__dirname, 'test-area')
    this.homebridgeInstalled = true
    await this.createStorage()

    const config = this.generateFullValidConfig(true)
    if (!config) {
      for (const check of [
        'survives-network-failure',
        'survives-wrong-settings',
        'no-secrets-in-log',
        'no-made-up-state',
      ] as const) {
        this.note(check, 'skipped', 'Runtime: there are no settings to test this with')
      }
      return
    }

    const result = await this.runHomebridgeTestScenario({
      name: 'no internet',
      config,
      expectStartup: true,
      expectPluginToLoad: true,
      description: 'plugin should handle network failures without crashing',
      check: 'survives-network-failure',
      debug: true,
      readStates: true,
    })
    this.noteStates(result)
    console.log(`States: ${JSON.stringify(result?.states)}, not reached: ${JSON.stringify([
      ...new Set(result?.unreached),
    ])}`)

    if (result?.success) {
      await this.testWrongSettings(config)
    } else {
      this.note('survives-wrong-settings', 'skipped', 'Runtime: this is only tested when the plugin can start without internet')
    }

    if (!findings.some(x => x.check === 'no-secrets-in-log')) {
      const withLogin = this.addLogins(config, this.configSchema?.schema)
      if (!this.secretsInLog.size && JSON.stringify(withLogin) !== JSON.stringify(config)) {
        await this.runWithLogins(withLogin)
      }
      this.noteSecrets(withLogin)
    }
  }

  /** Some plugins do not allow a login in an address. That is fine, so this only looks at what they write to the log. */
  private async runWithLogins(config: any): Promise<void> {
    console.log('\nTesting scenario: a login in an address')
    const { logs } = await this.runRealHomebridgeTest({
      name: 'a login in an address',
      config,
      expectStartup: true,
      description: 'plugin should not write the login to the log',
      debug: true,
    })
    // This is what `fetch` says. The plugin can't use such an address, so nobody has their password in it
    if (!logs.join('').includes('URL that includes credentials')) {
      this.findSecrets(logs)
    }
  }

  /** The same settings, with a login in each address where people can have one, such as `mqtt://user:password@host`. */
  private addLogins(value: any, schema: any, name = ''): any {
    if (Array.isArray(value)) {
      return value.map(x => this.addLogins(x, schema?.items, name))
    }
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, x]) => [
        key,
        this.addLogins(x, schema?.properties?.[key], key),
      ]))
    }
    if (typeof value !== 'string' || value.includes(CheckHomebridgePlugin.CONSTANTS.FAKE_SECRET)) {
      return value
    }
    // Only the author can say that people type an address here. We made up the other ones, such as for the service of a maker
    for (const address of [schema?.placeholder, schema?.default, schema?.examples].flat()) {
      const [start, scheme, host] = (typeof address === 'string' && address.match(RE_LOGIN_ADDRESS)) || []
      if (start && RE_HOME_ADDRESS.test(host)) {
        return `${scheme}user:${CheckHomebridgePlugin.CONSTANTS.FAKE_SECRET}LoginIn${name.replace(/[\W_]/g, '')}@${host}${address.slice(start.length)}`
      }
    }
    return value
  }

  /** Nothing could be reached, so the plugin cannot know if a door is closed. A virtual sensor never connects to anything. */
  private noteStates(result: TestResult | null): void {
    const check = 'no-made-up-state'
    const { states, unreached = [] } = result ?? {}
    if (!result?.success || !states) {
      this.note(check, 'skipped', 'Runtime: the accessories could not be read without internet')
    } else if (!states.count) {
      this.note(check, 'skipped', 'Runtime: without internet, it has no sensor, lock or garage door that could say something wrong')
    } else if (!states.safe.length) {
      this.pass(check, 'Runtime: without internet, no sensor, lock or garage door says that all is safe')
    } else if (!unreached.length) {
      this.note(check, 'skipped', 'Runtime: it did not try to connect to anything, so its sensors, locks and garage doors can be virtual')
    } else {
      const found = [
        ...new Set(states.safe.map(x => `a ${x.what} says "${x.says}"`)),
      ]
      this.review(
        check,
        `Runtime: ${found.join(', ')}, but the plugin could not connect to \`${unreached[0]}\`, so it cannot know that. `
        + 'Until the state is known, please answer with an error, such as `throw new this.api.hap.HapStatusError(-70402)` in `onGet`. The Home app then shows "No Response".',
        states.safe.map(x => x.what),
      )
    }
  }

  /** Homebridge started with `-I`, so it also answers someone who did not pair with it. */
  private async readStates(port: number): Promise<TestResult['states']> {
    const get = async (path: string, wait: number): Promise<any> => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        signal: AbortSignal.timeout(wait),
      })
      return await response.json()
    }
    try {
      // The first question waits for each accessory, and hides errors. A second one within 5 seconds only gives the list
      await get('/accessories', 1000).catch(() => {})
      const { accessories } = await get('/accessories', 5000)
      const services: any[] = accessories.flatMap((x: any) => x.services.map((y: any) => ({ aid: x.aid, characteristics: y.characteristics })))
      const found = services.flatMap(({ aid, characteristics }) => SAFE_STATES.flatMap((state) => {
        const idOf = (type: string) => {
          const id = characteristics.find((x: any) => x.type === type)?.iid
          return id && `${aid}.${id}`
        }
        const id = idOf(state.type)
        return id
          ? [
              {
                ...state,
                id,
                active: idOf(STATUS_ACTIVE),
                fault: idOf(STATUS_FAULT),
              },
            ]
          : []
      })).slice(0, 50)
      if (!found.length) {
        return { count: 0, safe: [] }
      }

      const ids = found.flatMap(x => [x.id, x.active, x.fault]).filter(Boolean)
      const { characteristics } = await get(`/characteristics?id=${ids.join(',')}`, 15000)
      const values = new Map(characteristics.map((x: any) => [
        `${x.aid}.${x.iid}`,
        x.status
          ? undefined
          : x.value,
      ]))
      return {
        count: found.length,
        safe: found
          .filter(x => values.get(x.id) === x.safe
            // It says itself that something is wrong
            && !(x.active && [false, 0].includes(values.get(x.active) as any))
            && !(x.fault && values.get(x.fault)))
          .map(({ what, says }) => ({ what, says })),
      }
    } catch (e) {
      console.log(`Could not read the accessories: ${this.handleError(e)}`)
      return undefined
    }
  }

  /** People make mistakes when they type a setting. The plugin can refuse it, but Homebridge must keep running. */
  private async testWrongSettings(config: any): Promise<void> {
    const check = 'survives-wrong-settings'
    const { MAX_STARTS } = CheckHomebridgePlugin.CONSTANTS
    const { alone, texts, ports } = findMistakes(config, this.configSchema?.schema)
    const all = [
      ...alone.map(x => [x]),
      ...(texts.length
        ? [texts]
        : []),
    ]
    if (!all.length) {
      this.note(check, 'skipped', 'Runtime: it has no setting with an address, a port, a path or a free text')
      return
    }
    const stops = await this.findStops(config, all.length > MAX_STARTS
      ? [
          ...all.slice(0, MAX_STARTS - 1),
          all.slice(MAX_STARTS - 1).flat(),
        ]
      : all, ports)
    if (!stops.length) {
      this.pass(check, 'Runtime: wrong settings - plugin should not stop Homebridge when a setting is wrong')
      return
    }
    const list = stops.map(x => x.mistakes.map(y => `\`${y.setting}\` is \`${y.value}\``).join(' and '))
    const message = `Runtime: Homebridge stops when ${list.join(', and when ')} - ${stops[0].error.split('\n')[0]}`
    this.fail(check, message)
    this.detailedFailures.push({
      message,
      config,
      scenario: 'wrong settings',
      isRuntimeFailure: true,
      wrongSettings: stops.map(({ mistakes, error }) => ({
        settings: mistakes.map(({ setting, value, why }) => ({ setting, value, why })),
        error,
      })),
    })
  }

  /**
   * Starts Homebridge once with each group of mistakes, and returns the ones that stop it. When a larger group does, it
   * looks which part of the group it is.
   */
  private async findStops(config: any, groups: Mistake[][], ports: Array<Mistake['path']>): Promise<Array<{ mistakes: Mistake[], error: string }>> {
    const { STARTS_AT_ONCE } = CheckHomebridgePlugin.CONSTANTS
    const start = async (mistakes: Mistake[], move = 0) => {
      const result = await this.runRealHomebridgeTest({
        name: 'wrong settings',
        config: makeMistakes(config, mistakes, ports, move),
        expectStartup: true,
        description: 'plugin should not stop Homebridge when a setting is wrong',
      })
      this.findSecrets(result.logs)
      console.log(`${mistakes.map(x => `${x.setting} = ${x.value}`).join(', ')}: ${result.success
        ? 'PASSED'
        : `STOPPED - ${result.error}`}`)
      return result
    }

    const stops: Array<{ mistakes: Mistake[], error: string }> = []
    for (let i = 0; i < groups.length; i += STARTS_AT_ONCE) {
      const batch = groups.slice(i, i + STARTS_AT_ONCE)
      console.log(`\nTesting scenario: wrong settings, ${batch.length} at the same time`)
      const results = await Promise.all(batch.map((x, j) => start(x, j * 20)))
      for (const mistakes of batch.filter((_, j) => !results[j].success)) {
        const size = Math.ceil(mistakes.length / STARTS_AT_ONCE)
        const parts = mistakes.length > 1
          ? Array.from({
              length: Math.ceil(mistakes.length / size),
            }, (_, j) => mistakes.slice(j * size, (j + 1) * size))
          : []
        const smaller = await this.findStops(config, parts, ports)
        if (smaller.length) {
          stops.push(...smaller)
          continue
        }
        // The other starts can be the reason, such as when the plugin always uses the same port. So try it without them
        const { success, error } = await start(mistakes)
        if (!success) {
          stops.push({
            mistakes,
            error: String(error),
          })
        }
      }
    }
    return stops
  }

  /** Looks for the passwords and keys that our settings gave to the plugin. */
  private findSecrets(logs: string[]): void {
    const { FAKE_SECRET } = CheckHomebridgePlugin.CONSTANTS
    // A long line can be in two parts
    const text = logs.map(x => x.replace(/^STD(?:OUT|ERR): /, '')).join('')
    const add = (name: string, index: number) => {
      if (!this.secretsInLog.has(name)) {
        const start = text.lastIndexOf('\n', index) + 1
        this.secretsInLog.set(name, stripVTControlCharacters(text.slice(Math.max(start, index - 300), index + 100).split('\n')[0])
          .replaceAll('`', '\'')
          .trim())
      }
    }
    for (const { 1: name, index } of text.matchAll(new RegExp(`${FAKE_SECRET}(\\w*)`, 'g'))) {
      add(name
        ? name.startsWith('LoginIn')
          ? `the password in the address of \`${name.slice('LoginIn'.length)}\``
          : `\`${name}\``
        : 'a password or key', index)
    }
    // A login in a web request is written as Base64, which everyone can read. It looks different for each place in it
    for (const before of [0, 1, 2]) {
      const encoded = Buffer.from('x'.repeat(before) + FAKE_SECRET).toString('base64')
      const index = text.indexOf(encoded.slice(Math.ceil(before * 8 / 6), Math.floor((before + FAKE_SECRET.length) * 8 / 6)))
      if (index !== -1) {
        add('in the header of a web request', index)
      }
    }
  }

  private noteSecrets(config?: any): void {
    if (this.secretsInLog.size) {
      this.fail(
        'no-secrets-in-log',
        `Runtime: the plugin writes a password or key from its settings to the log: ${[
          ...this.secretsInLog.keys(),
        ].join(', ')}. `
        + `For example in this line: \`${[
          ...this.secretsInLog.values(),
        ][0]}\`. `
        + `${[
          ...this.secretsInLog.keys(),
        ].some(x => x.includes('in the address of'))
          ? 'Some people have a login in an address, such as `http://user:password@192.168.1.10`, so we tried that. '
          : ''}`
          + 'People share their log when they ask for help. Please leave these out, also in debug lines and in the details of an error.',
      )
    } else if (JSON.stringify(config ?? null).includes(CheckHomebridgePlugin.CONSTANTS.FAKE_SECRET)) {
      this.note('no-secrets-in-log', 'pass', 'Runtime: no password or key from the settings was in the log')
    } else {
      this.note('no-secrets-in-log', 'skipped', 'Runtime: it has no setting for a password or key')
    }
  }

  private collectDiskWrites(writes: unknown): void {
    // A setting for a folder gets our own text, so then it is not the choice of the plugin to write there
    const fromSetting = join(this.testPath, CheckHomebridgePlugin.CONSTANTS.TEST_VALUE)
    for (const write of Array.isArray(writes)
      ? writes
      : []) {
      const path = write?.path
      if (typeof path === 'string' && path !== fromSetting && !path.startsWith(`${fromSetting}/`)) {
        this.diskWritePaths.add(path)
      }
    }
  }

  /** How to start a process with code from the plugin: without rights, and without the settings of these checks. */
  private asPlugin(env: Record<string, string> = {}) {
    return {
      cwd: this.testPath,
      ...CheckHomebridgePlugin.CONSTANTS.PLUGIN_USER,
      env: {
        PATH: process.env.PATH,
        HOME: CheckHomebridgePlugin.CONSTANTS.PLUGIN_HOME,
        ...env,
      },
    }
  }

  /** Let the plugin write in this folder. Only for folders it could not reach before, as it could add links to others. */
  private async giveToPlugin(folder: string): Promise<void> {
    const { uid, gid } = CheckHomebridgePlugin.CONSTANTS.PLUGIN_USER
    for (const file of await fs.readdir(folder)) {
      await fs.lchown(join(folder, file), uid, gid)
    }
    await fs.lchown(folder, uid, gid)
  }

  private async readMonitorLogs(storagePath: string): Promise<Required<Pick<TestResult, 'httpRequests' | 'suspiciousFileAccess' | 'diskWrites' | 'unreached'>>> {
    const [httpRequests, suspiciousFileAccess, diskWrites, connections] = await Promise.all([
      'http-requests.json',
      'http-requests-files.json',
      'http-requests-writes.json',
      'http-requests-connections.json',
    ].map(name => this.readMonitorLog(storagePath, name)))
    return {
      httpRequests: httpRequests.filter(entry => [entry.url, entry.method, entry.scenario].every(x => typeof x === 'string')),
      suspiciousFileAccess: suspiciousFileAccess.filter(entry => typeof (entry.path || entry.command) === 'string'),
      diskWrites,
      unreached: connections
        .filter(x => typeof x.to === 'string' && x.connected === false && !RE_UPDATE_ADDRESS.test(x.to.replace(/:\d+$/, '')))
        .map(x => x.to.slice(0, 100)),
    }
  }

  /** What the monitor saved in the storage folder. The plugin can write there too, so it can be anything. */
  private async readMonitorLog(storagePath: string, name: string): Promise<any[]> {
    try {
      const path = join(storagePath, name)
      // Reading a pipe would wait for ever
      const content = (await fs.lstat(path)).isFile()
        ? await fs.readJson(path)
        : []
      return Array.isArray(content)
        ? content.filter(entry => entry && typeof entry === 'object')
        : []
    } catch {
      // There is no file when there was nothing to save
      return []
    }
  }

  private async createTestArea(): Promise<void> {
    this.testPath = resolve(__dirname, 'test-area')

    if (await fs.pathExists(this.testPath)) {
      await fs.remove(this.testPath)
    }

    await fs.mkdirp(this.testPath)
    await fs.writeJson(join(this.testPath, 'package.json'), {
      private: true,
      name: 'test-area',
      description: 'n/a',
      version: '0.0.0',
    }, { spaces: 4 })
    await this.createStorage()
  }

  private async createStorage(): Promise<void> {
    this.storageRoot = resolve(__dirname, 'storage')
    await fs.emptyDir(this.storageRoot)
    // Without this, Node reads the `.js` files in here as ES modules, as these checks are one
    await fs.writeJson(join(this.storageRoot, 'package.json'), {})
  }

  private npm(args: string[]): string {
    const { status, stdout, stderr } = spawnSync('npm', [
      ...args,
      ...CheckHomebridgePlugin.CONSTANTS.NPM_WITHOUT_CODE,
    ], {
      cwd: this.testPath,
      encoding: 'utf8',
      timeout: 5 * 60 * 1000,
      // npm names every file of the plugin. With the normal limit, it is stopped when there are thousands of them
      maxBuffer: 100 * 1024 * 1024,
    })
    if (status !== 0) {
      console.log(stderr)
      const message = `Installation: failed to install [${status}]`
      if (RE_NOT_ON_NPM.test(stderr)) {
        this.fail('installs', message)
      } else {
        this.couldNotCheck('installs', message)
      }
      throw new Error('Failed to install')
    }
    return stdout
  }

  /** Only unpacks the plugin itself. Installing it would run its scripts, and those of its dependencies. */
  private async download(): Promise<void> {
    const target = join(this.testPath, 'node_modules', this.packageName)
    await fs.mkdirp(target)

    let archive = this.archive
    if (!archive) {
      // Both steps must use the version from npm, even if package.json says something else.
      this.packageVersion = this.npm(['view', this.packageName, 'dist-tags.latest']).trim()
      await this.waitForFile()
      this.npm(['pack', `${this.packageName}@${this.packageVersion}`])
      const files = (await fs.readdir(this.testPath)).filter(file => file.endsWith('.tgz'))
      archive = join(this.testPath, files[0])
    }
    execFileSync('tar', [
      '-xzf',
      archive,
      '-C',
      target,
      '--strip-components=1',
      '--no-same-owner',
    ])
    if (this.archive) {
      const { name, version } = await this.readPackageJson()
      if (name !== this.packageName || !version || !valid(version)) {
        throw new Error('The local archive must contain the requested plugin with a valid version')
      }
      this.packageVersion = version
    }
  }

  /** npm lists a new version some minutes before its file can be downloaded. That is not a problem of the plugin. */
  private async waitForFile(): Promise<void> {
    const url = this.npm(['view', `${this.packageName}@${this.packageVersion}`, 'dist.tarball']).trim()
    for (let i = 0; i < 20; i += 1) {
      const status = await fetch(url, { method: 'HEAD' }).then(res => res.status, () => 0)
      if (status !== 404) {
        return
      }
      console.log(`npm does not have the file of ${this.packageVersion} yet, waiting...`)
      await new Promise(resolve => setTimeout(resolve, 30 * 1000))
    }
    this.couldNotCheck('installs', `Installation: npm does not have the file of version ${this.packageVersion} yet`)
    throw new Error('Failed to install')
  }

  private async install(): Promise<void> {
    await this.giveToPlugin(this.testPath)
    return new Promise<void>((resolve, reject) => {
      const proc = spawn('npm', ['install', this.archive ?? `${this.packageName}@${this.packageVersion}`], {
        ...this.asPlugin(),
        stdio: 'inherit',
      })

      let settled = false
      let timer: ReturnType<typeof setTimeout>
      const finish = (fn: () => void): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        fn()
      }

      // Guard against a hung install (registry stall, spawn never closing).
      timer = setTimeout(() => {
        proc.kill('SIGKILL')
        finish(() => {
          this.couldNotCheck('installs', 'Installation: timed out after 5 minutes')
          reject(new Error('Install timed out'))
        })
      }, 5 * 60 * 1000)

      // Without this, a failure to spawn `npm` (ENOENT) would never settle
      // the promise and the whole run would hang.
      proc.on('error', (err) => {
        finish(() => {
          this.couldNotCheck('installs', `Installation: failed to start npm - ${this.handleError(err)}`)
          reject(err instanceof Error
            ? err
            : new Error(String(err)))
        })
      })

      proc.on('close', (code) => {
        finish(() => {
          if (code === 0) {
            this.pass('installs', 'Installation: successfully installed')
            resolve()
          } else {
            this.noteFailedInstall(`Installation: failed to install [${code}]`)
            reject(new Error('Failed to install'))
          }
        })
      })
    })
  }

  private noteFailedInstall(message: string): void {
    const systems = this.supportedSystems
    const processors = this.supportedProcessors
    if (!supports(systems, 'linux')) {
      this.cannotRunHere(message, `os: ${systems.join(', ')}`, `Installation: the plugin does not support Linux, as \`os\` in \`package.json\` is \`${JSON.stringify(systems)}\`.`)
    } else if (!supports(processors, process.arch)) {
      this.cannotRunHere(message, `cpu: ${processors.join(', ')}`, `Installation: the plugin does not support \`${process.arch}\` processors, as \`cpu\` in \`package.json\` is \`${JSON.stringify(processors)}\`.`)
    } else {
      this.fail('installs', message)
    }
  }

  private async testPackageJson(): Promise<void> {
    try {
      const packageJSON = await this.readPackageJson()

      // Monorepo plugins declare their package folder in repository.directory
      if (typeof packageJSON.repository === 'object' && packageJSON.repository?.directory) {
        this.gitHubDirectory = `${packageJSON.repository.directory.replace(/\/+$/, '')}/`
      }

      this.supportedSystems = [packageJSON.os ?? []].flat().filter(x => typeof x === 'string')
      this.supportedProcessors = [packageJSON.cpu ?? []].flat().filter(x => typeof x === 'string')

      await this.validateLicence(packageJSON)
      this.validateHomepage(packageJSON)
      this.validateBugsUrl(packageJSON)
      this.findRepository(packageJSON)
      this.validateKeywords(packageJSON)
      this.validateScripts(packageJSON)
      await this.validateEngineVersions(packageJSON)
    } catch (e) {
      this.couldNotCheck('loads', `Package JSON: failed to process as ${this.handleError(e)}`)
    }
  }

  private async readPackageJson(): Promise<PackageJSON> {
    const packagePath = join(this.testPath, 'node_modules', this.packageName, 'package.json')
    return await fs.readJson(packagePath) as PackageJSON
  }

  private validateHomepage(packageJSON: PackageJSON): void {
    if (packageJSON.homepage?.startsWith('https://')) {
      this.pass('homepage', 'Package JSON: `homepage` exists')
    } else {
      this.fail('homepage', 'Package JSON: `homepage` missing or does not start with `https://`')
    }
  }

  private validateBugsUrl(packageJSON: PackageJSON): void {
    if (packageJSON.bugs?.url) {
      const bugsUrl = packageJSON.bugs.url

      if (bugsUrl.startsWith('https://')) {
        this.pass('bugs-url', 'Package JSON: `bugs.url` exists and seems a valid URL')

        // Extract GitHub info from URL format: https://github.com/author/repo/... or https://www.github.com/author/repo/...
        const parts = bugsUrl.split('/')
        // parts[0] = 'https:', parts[1] = '', parts[2] = 'github.com' or 'www.github.com'
        // parts[3] = author, parts[4] = repo
        if (parts.length >= 5 && (parts[2] === 'github.com' || parts[2] === 'www.github.com')) {
          this.gitHubAuthor = parts[3] || ''
          this.gitHubRepo = parts[4] || ''
        } else {
          this.gitHubAuthor = ''
          this.gitHubRepo = ''
          // Without a GitHub repo the GitHub checks below cannot run, so this
          // must fail rather than be skipped
          this.failed.push(`GitHub Repo: the source code must be on a public GitHub repository with issues enabled, but \`bugs.url\` (\`${bugsUrl}\`) does not point to one — set it to the repository's issues page, e.g. \`https://github.com/owner/repo/issues\` (see [Certified by Homebridge](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge))`)
        }
      } else {
        this.fail('bugs-url', 'Package JSON: `bugs.url` exists but does not start with `https://`')
      }
    } else {
      this.fail('bugs-url', 'Package JSON: `bugs.url` missing')
    }
  }

  /**
   * `repository` counts too, so the author also gets the results of the GitHub checks when `bugs.url` is missing.
   */
  private findRepository(packageJSON: PackageJSON): void {
    if (this.gitHubAuthor && this.gitHubRepo) {
      return
    }
    const url = typeof packageJSON.repository === 'string'
      ? packageJSON.repository
      : packageJSON.repository?.url
    const [, author, repo] = url?.match(RE_GITHUB_REPOSITORY) ?? []
    if (!author || !repo) {
      this.note('source-public', 'problem', 'GitHub Repo: neither `repository` nor `bugs.url` in `package.json` points to a GitHub repository. The source code must be public on GitHub, with issues enabled')
    } else {
      this.gitHubAuthor = author
      this.gitHubRepo = repo
    }
  }

  private async validateLicence(packageJSON: PackageJSON): Promise<void> {
    const licence = packageJSON.license ?? packageJSON.licenses
    if (licence === 'UNLICENSED') {
      this.note('licence', 'problem', 'Package JSON: `license` is `UNLICENSED`, so nobody is allowed to use or change the plugin')
      return
    }
    const files = await fs.readdir(join(this.testPath, 'node_modules', this.packageName))
    if ((licence && Object.keys(licence).length) || files.some(file => RE_LICENCE_FILE.test(file))) {
      this.note('licence', 'pass', 'Package JSON: the plugin has a licence')
    } else {
      this.note('licence', 'problem', 'Package JSON: `license` is missing, and there is no licence file')
    }
  }

  private validateKeywords(packageJSON: PackageJSON): void {
    if (Array.isArray(packageJSON.keywords)) {
      const keywords = packageJSON.keywords
      if (keywords.includes(CheckHomebridgePlugin.CONSTANTS.REQUIRED_KEYWORD)) {
        this.note('keyword', 'pass', 'Package JSON: `\'homebridge-plugin\'` in `keywords` exists')
        if (keywords.length > 1) {
          this.pass('extra-keywords', 'Package JSON: `keywords` exist and contain `\'homebridge-plugin\'`')
        } else {
          this.fail('extra-keywords', 'Package JSON: more `keywords` apart from `\'homebridge-plugin\'` should exist')
        }
      } else {
        this.fail('keyword', 'Package JSON: `\'homebridge-plugin\'` in `keywords` missing')
      }

      // The Homebridge UI reads these to adapt the child bridge defaults and plugin card
      const transportKeywords: readonly string[] = CheckHomebridgePlugin.CONSTANTS.TRANSPORT_KEYWORDS
      if (keywords.some(keyword => typeof keyword === 'string' && transportKeywords.includes(keyword.toLowerCase()))) {
        this.pass('transport-keywords', 'Package JSON: `keywords` declare the supported transports (`\'supports-hap\'` and/or `\'supports-matter\'`)')
      } else {
        this.fail('transport-keywords', 'Package JSON: `keywords` must include at least one of `\'supports-hap\'` or `\'supports-matter\'` — see [Declaring Supported Transports](https://github.com/homebridge/plugins#declaring-supported-transports)')
      }
    } else {
      this.fail('keyword', 'Package JSON: `keywords` property missing')
    }
  }

  private validateScripts(packageJSON: PackageJSON): void {
    if (!packageJSON.scripts) {
      this.note('no-install-scripts', 'pass', 'Package JSON: there are no `scripts`')
    }
    if (typeof packageJSON.scripts === 'object' && packageJSON.scripts) {
      for (const script of CheckHomebridgePlugin.CONSTANTS.FORBIDDEN_SCRIPTS) {
        if (packageJSON.scripts[script]) {
          this.fail('no-install-scripts', `Package JSON: \`'${script}'\` in \`scripts\` is not allowed`)
        } else {
          this.pass('no-install-scripts', `Package JSON: \`'${script}'\` in \`scripts\` is not present`)
        }
      }
    }
  }

  private async validateEngineVersions(packageJSON: PackageJSON): Promise<void> {
    if (!packageJSON.engines) {
      this.failed.push('Package JSON: `engines` property missing')
      this.note('node-versions', 'problem', 'Package JSON: `engines.node` property missing')
      this.note('homebridge-version', 'problem', 'Package JSON: `engines.homebridge` property missing')
      return
    }

    await this.validateNodeVersion(packageJSON.engines.node)
    await this.validateHomebridgeVersion(packageJSON.engines.homebridge)
  }

  private async validateNodeVersion(nodeVersion?: string): Promise<void> {
    if (!nodeVersion) {
      this.fail('node-versions', 'Package JSON: `engines.node` property missing')
      return
    }

    try {
      const { body } = await request(CheckHomebridgePlugin.CONSTANTS.URLS.NODE_DIST, {
        headers: {
          'User-Agent': CheckHomebridgePlugin.CONSTANTS.HEADERS.USER_AGENT,
        },
      })
      const versionList = await body.json() as NodeVersion[]

      for (const major of CheckHomebridgePlugin.CONSTANTS.NODE_MAJORS) {
        const latest = versionList.find(x => x.version.startsWith(`v${major}.`))?.version
        if (latest && satisfies(latest, nodeVersion)) {
          this.pass('node-versions', `Package JSON: \`engines.node\` property is compatible with Node ${major}`)
        } else {
          this.fail('node-versions', `Package JSON: \`engines.node\` property is not compatible with Node ${major}`)
        }
      }
    } catch (e) {
      this.couldNotCheck('node-versions', `Package JSON: failed to check Node compatibility as ${this.handleError(e)}`)
    }
  }

  private async validateHomebridgeVersion(homebridgeVersion?: string): Promise<void> {
    if (!homebridgeVersion) {
      this.fail('homebridge-version', 'Package JSON: `engines.homebridge` property missing')
      return
    }

    try {
      const { body } = await request(`${CheckHomebridgePlugin.CONSTANTS.URLS.NPM_REGISTRY}/homebridge`, {
        headers: {
          accept: CheckHomebridgePlugin.CONSTANTS.HEADERS.NPM_ACCEPT,
        },
      })

      const bodyJson = await body.json() as NPMPackageInfo
      const latestVersion = bodyJson['dist-tags'].latest

      if (satisfies(latestVersion, homebridgeVersion)) {
        this.pass('homebridge-version', `Package JSON: \`engines.homebridge\` property is compatible with Homebridge ${latestVersion}`)
      } else {
        this.fail('homebridge-version', `Package JSON: \`engines.homebridge\` property is not compatible with Homebridge ${latestVersion}`)
      }
    } catch (e) {
      this.couldNotCheck('homebridge-version', `Package JSON: failed to check Homebridge compatibility as ${this.handleError(e)}`)
    }
  }

  /** Whether the plugin can run on this computer. */
  private async testPluginLoads(): Promise<boolean> {
    // `homebridge` is a peer dep and many plugins import runtime values from
    // it at module load. Ensure it's present before importing the entry,
    // otherwise this fails with "Cannot find package 'homebridge'".
    try {
      await this.ensureHomebridgeInstalled()
    } catch (e) {
      console.log('Could not pre-install homebridge before initializer check:', this.handleError(e))
    }

    const report = await this.loadPlugin()
    if (report.initializer) {
      this.pass('loads', 'Package JSON: initializer function found')
      this.testRegisteredNames(report.names)
    } else if (report.initializer === false) {
      this.fail('loads', 'Package JSON: no initializer function found')
    } else if (RE_NO_BLUETOOTH.test(report.error ?? '')) {
      this.cannotRunHere(`Package JSON: failed to import plugin as ${report.error}`, 'bluetooth', 'Package JSON: the plugin only loads on a computer with Bluetooth.')
      return false
    } else {
      this.fail('loads', `Package JSON: failed to import plugin as ${report.error}`)
    }
    return true
  }

  private loadPlugin(): Promise<LoadReport> {
    return new Promise((resolve) => {
      const proc = spawn('node', [
        join(__dirname, 'load-plugin.ts'),
        join(this.testPath, 'node_modules', this.packageName),
      ], {
        ...this.asPlugin(),
        stdio: ['ignore', 'inherit', 'inherit', 'pipe'],
      })
      const failed = (error: string) => resolve({ initializer: null, names: [], error })

      let output = ''
      proc.stdio[3]?.on('data', (data: Buffer) => output += data.toString())

      const timer = setTimeout(() => {
        proc.kill('SIGKILL')
        failed(`it did not finish in ${CheckHomebridgePlugin.CONSTANTS.RUNTIME_TEST_TIMEOUT / 1000} seconds`)
      }, CheckHomebridgePlugin.CONSTANTS.RUNTIME_TEST_TIMEOUT)
      proc.on('error', e => failed(this.handleError(e)))
      // Not 'close', as a process that the plugin started can keep the pipe open
      proc.on('exit', code => setTimeout(() => {
        clearTimeout(timer)
        const report = this.parseLoadReport(output)
        if (report) {
          resolve(report)
        } else {
          failed(`its code stopped the process [${code}]`)
        }
      }, 500))
    })
  }

  private parseLoadReport(output: string): LoadReport | null {
    try {
      const { initializer, names, error } = JSON.parse(output)
      const valid = [true, false, null].includes(initializer)
        && Array.isArray(names)
        && names.every(name => typeof name === 'string')
      return valid
        ? {
            initializer,
            names,
            error: String(error),
          }
        : null
    } catch {
      return null
    }
  }

  /**
   * Cross-check the schema alias against the name the plugin actually
   * registers in code. Catches the repo/alias mismatch class of bug
   * where the config UI form never binds to the running platform.
   */
  private testRegisteredNames(names: string[]): void {
    const alias = this.configSchema?.pluginAlias
    if (typeof alias !== 'string') {
      return
    }
    if (names.length === 0) {
      this.note('alias-matches-code', 'skipped', 'Config Schema JSON: the platform name could not be read from the code')
    } else if (names.includes(alias)) {
      this.pass('alias-matches-code', 'Config Schema JSON: `pluginAlias` matches the platform/accessory registered in code')
    } else {
      this.fail(
        'alias-matches-code',
        `Config Schema JSON: \`pluginAlias\` ("${alias}") does not match the name registered in code `
        + `(found: ${names.map(n => `"${n}"`).join(', ')}). `
        + 'The `pluginAlias` must equal the platform name passed to `api.registerPlatform()`, or the settings UI will not work.',
      )
    }
  }

  /** A beta also counts, as then someone is still working on the plugin. */
  private checkAge({ versions, time = {} }: NPMPackageInfo): void {
    const newest = Math.max(...Object.keys(versions).map(x => Date.parse(time[x])).filter(x => !Number.isNaN(x)))
    if (!Number.isFinite(newest)) {
      this.note('recent-version', 'error', 'NPM Package: could not find when the last version was published')
      return
    }
    const day = new Date(newest).toISOString().slice(0, 10)
    this.note('recent-version', Date.now() - newest > CheckHomebridgePlugin.CONSTANTS.OLD_AFTER
      ? 'problem'
      : 'pass', `NPM Package: the last version is from ${day}`)
  }

  private async testNpmPackage(): Promise<void> {
    if (this.archive) {
      return
    }
    try {
      const npmUrl = `${CheckHomebridgePlugin.CONSTANTS.URLS.NPM_REGISTRY}/${encodeURIComponent(this.packageName).replace(RE_ENCODED_AT, '@')}`
      const { body } = await request(npmUrl, {
        headers: {
          // The short answer (`NPM_ACCEPT`) does not say when a version was published
          accept: 'application/json',
        },
      })

      const bodyJson = await body.json() as NPMPackageInfo
      const latestVersion = bodyJson['dist-tags'].latest
      this.npmLatestVersion = latestVersion
      if (prerelease(latestVersion)) {
        this.fail('not-a-beta', `NPM Package: everyone who installs the plugin gets \`${latestVersion}\`, which is a beta. Publish betas with \`npm publish --tag beta\`, and a normal version without a \`-\` in its number`)
      } else {
        this.pass('not-a-beta', 'NPM Package: the normal version is not a beta')
      }
      const deprecatedMessage = bodyJson.versions[latestVersion]?.deprecated

      if (deprecatedMessage) {
        this.fail('not-deprecated', 'NPM Package: has been deprecated')
      } else {
        this.pass('not-deprecated', 'NPM Package: has not been deprecated')
      }
      this.checkAge(bodyJson)
      const hasProvenance = !!bodyJson.versions[latestVersion]?.dist?.attestations?.provenance
      this.note('npm-provenance', hasProvenance
        ? 'pass'
        : 'problem', hasProvenance
        ? 'NPM Package: npm shows that it was built from its public code'
        : `NPM Package: version ${latestVersion} has no provenance, so npm cannot show that it was built from your code on GitHub. You get it with [trusted publishing](https://docs.npmjs.com/trusted-publishers), when a GitHub workflow publishes the plugin`)
    } catch (e) {
      this.couldNotCheck('not-deprecated', `NPM Package: could not request information as ${this.handleError(e)}`)
      this.note('not-a-beta', 'error', 'NPM Package: could not find the normal version')
    }
  }

  private async testConfigSchema(): Promise<void> {
    const schemaPath = join(this.testPath, 'node_modules', this.packageName, 'config.schema.json')

    if (!await fs.pathExists(schemaPath)) {
      this.fail('schema-exists', 'Config Schema JSON: missing file')
      return
    }

    try {
      const configSchema = await fs.readJson(schemaPath) as ConfigSchema
      // For the step that runs the plugin. The checks of the schema itself look at the file as it is
      this.configSchema = {
        ...configSchema,
        schema: withoutReferences(configSchema.schema),
      }
      this.pass('schema-exists', 'Config Schema JSON: exists and is valid JSON')

      // Validate that it's a proper JSON Schema
      this.validateJsonSchema(configSchema)

      this.validateConfigSchema(configSchema)
    } catch (e) {
      this.fail('schema-exists', 'Config Schema JSON: does not contain valid JSON')
    }
  }

  private validateJsonSchema(configSchema: any): void {
    // Use require to load AJV since it has complex exports
    const Ajv = require('ajv')

    // Initialize AJV with draft-07 support (commonly used for config.schema.json)
    const ajv = new Ajv({ strict: false, allErrors: true })

    // The Homebridge UI does not need a schema when the plugin brings its own settings page
    if (configSchema.schema === undefined && configSchema.customUi === true) {
      this.pass('schema-valid', 'Config Schema JSON: there is no `schema`, as the plugin has its own settings page')
      this.note('schema-required-list', 'pass', 'Config Schema JSON: there is no `schema`')
      return
    }

    // Check if it has a schema property which should be a valid JSON Schema
    if (!configSchema.schema || typeof configSchema.schema !== 'object') {
      this.fail('schema-valid', 'Config Schema JSON: missing or invalid `schema` property')
      return
    }

    // Basic JSON Schema validation - check for common schema properties
    const schema = configSchema.schema

    // Check for common mistake: using 'required' as a boolean property on fields
    const hasRequiredBooleanError = this.checkForRequiredBooleanMistake(schema)

    // Validate it's a valid JSON Schema by compiling it
    try {
      ajv.compile(schema)
      this.note('schema-required-list', 'pass', 'Config Schema JSON: `required` is only used as a list')
      this.note('schema-valid', 'pass', 'Config Schema JSON: contains valid JSON Schema')
      this.passed.push('Config Schema JSON: contains valid JSON Schema')
    } catch (e) {
      const error = e instanceof Error
        ? e.message
        : String(e)
      this.noteSchemaErrors(ajv, schema, error)

      // Check if this is the common 'required must be array' error pattern
      if (error.includes('required must be array') && hasRequiredBooleanError) {
        this.failed.push(
          'Config Schema JSON: schema is invalid - `required` should not be a boolean property on individual fields. '
          + 'In JSON Schema, `required` must be an array at the object level listing required property names. '
          + 'Remove `"required": true/false` from individual properties and use `"required": ["property1", "property2"]` at the object level instead.',
        )
        return
      }

      // Check for duplicate enum values (causes cascading AJV errors on items/anyOf)
      if (error.includes('should NOT have duplicate items')) {
        this.failed.push(
          'Config Schema JSON: schema is invalid - an `enum` array contains duplicate values. '
          + 'Each value in an `enum` must be unique. Remove the duplicate entries.',
        )
        return
      }

      // Check for 'items should/must be array' or 'items should/must match' errors which often mean invalid properties on array schemas
      if (error.includes('items must be array') || error.includes('items should be array')
        || error.includes('items must match a schema') || error.includes('items should match some schema')) {
        this.failed.push(
          'Config Schema JSON: schema is invalid - array schemas have invalid properties. '
          + 'Arrays in JSON Schema should only have `type`, `items`, `minItems`, `maxItems`, etc. '
          + 'Remove invalid properties like `"required": true/false` from array definitions. '
          + 'The `items` property should define the schema for array elements, not be set to a boolean.',
        )
        return
      }

      // Split AJV validation errors by comma for better formatting
      const errorParts = error.split(', ').map(part => part.trim()).filter(part => part)

      // Filter out repetitive 'required must be array' errors if there are many
      const requiredErrors = errorParts.filter(part => part.includes('required must be array'))
      const otherErrors = errorParts.filter(part => !part.includes('required must be array'))

      if (requiredErrors.length > 3) {
        // Consolidate repetitive required errors
        const consolidatedErrors = [
          ...otherErrors,
          `${requiredErrors.length} instances of: required must be array (should not use 'required' as a boolean property on fields)`,
        ]

        if (consolidatedErrors.length > 1) {
          this.failed.push(`Config Schema JSON: schema is invalid:\n  - ${consolidatedErrors.join('\n  - ')}`)
        } else {
          this.failed.push(`Config Schema JSON: ${consolidatedErrors[0]}`)
        }
      } else if (errorParts.length > 1) {
        // Format as a main error with sub-bullets for each validation issue
        this.failed.push(`Config Schema JSON: schema is invalid:\n  - ${errorParts.join('\n  - ')}`)
      } else {
        // Single error, keep it simple
        this.failed.push(`Config Schema JSON: ${error}`)
      }
    }

    // Check for common JSON Schema properties that should be present
    if (schema.type && typeof schema.type === 'string') {
      this.passed.push('Config Schema JSON: schema has valid `type` property')
    } else if (!schema.oneOf && !schema.anyOf && !schema.allOf) {
      // Only require 'type' if it's not using combinators
      this.fail('schema-valid', schema.properties
        ? 'Config Schema JSON: `"type": "object"` is missing in `schema`. Add it next to `properties`'
        : 'Config Schema JSON: `schema` has no `type` and no `properties`. Add `"type": "object"`, and move your fields into `"properties": { ... }`')
    }

    // Validate properties if it's an object schema
    if (schema.type === 'object' && schema.properties && typeof schema.properties === 'object') {
      this.passed.push('Config Schema JSON: schema has valid `properties` for object type')
    } else if (schema.type === 'object' && !schema.properties) {
      this.fail('schema-valid', 'Config Schema JSON: object schema missing `properties`')
    }
  }

  /**
   * Many plugins use `"required": true` on a single field, so that has a check of its own. The rest of the schema is
   * then checked without it.
   */
  private noteSchemaErrors(ajv: { compile: (schema: any) => unknown }, schema: any, error: string): void {
    let oldRequired = 0
    const cleaned = JSON.parse(JSON.stringify(schema), (key, value) => {
      if (key === 'required' && typeof value === 'boolean') {
        oldRequired += 1
        return undefined
      }
      return value
    })

    if (oldRequired) {
      this.note('schema-required-list', 'problem', `Config Schema JSON: \`"required": true\` (or \`false\`) is used on ${oldRequired} field${oldRequired > 1
        ? 's'
        : ''}. It must be a list on the object that contains the fields, such as \`"required": ["username", "password"]\``)
      try {
        ajv.compile(cleaned)
        this.note('schema-valid', 'pass', 'Config Schema JSON: contains valid JSON Schema, apart from `required`')
      } catch (e) {
        this.note('schema-valid', 'problem', `Config Schema JSON: schema is invalid: ${this.handleError(e)}`)
      }
    } else {
      this.note('schema-required-list', 'pass', 'Config Schema JSON: `required` is only used as a list')
      this.note('schema-valid', 'problem', `Config Schema JSON: schema is invalid: ${error}`)
    }
  }

  private checkForRequiredBooleanMistake(schema: any): boolean {
    if (!schema || typeof schema !== 'object') {
      return false
    }

    // Check if this level has a 'required' property that's a boolean
    if ('required' in schema && typeof schema.required === 'boolean') {
      return true
    }

    // Recursively check properties
    if (schema.properties && typeof schema.properties === 'object') {
      for (const value of Object.values(schema.properties)) {
        if (this.checkForRequiredBooleanMistake(value)) {
          return true
        }
      }
    }

    // Check items for arrays
    if (schema.items) {
      if (Array.isArray(schema.items)) {
        for (const item of schema.items) {
          if (this.checkForRequiredBooleanMistake(item)) {
            return true
          }
        }
      } else if (this.checkForRequiredBooleanMistake(schema.items)) {
        return true
      }
    }

    // Check combinators
    for (const combinator of ['oneOf', 'anyOf', 'allOf']) {
      if (schema[combinator] && Array.isArray(schema[combinator])) {
        for (const branch of schema[combinator]) {
          if (this.checkForRequiredBooleanMistake(branch)) {
            return true
          }
        }
      }
    }

    return false
  }

  private validateConfigSchema(configSchema: ConfigSchema): void {
    // Validate pluginAlias
    if (typeof configSchema.pluginAlias === 'string') {
      this.pass('plugin-alias', 'Config Schema JSON: contains a valid `pluginAlias`')
    } else {
      this.fail('plugin-alias', 'Config Schema JSON: does not contain a valid `pluginAlias`')
    }

    // Validate pluginType
    if (configSchema.pluginType === CheckHomebridgePlugin.CONSTANTS.REQUIRED_PLUGIN_TYPE) {
      this.pass('platform-plugin', 'Config Schema JSON: the `pluginType` is set to `\'platform\'`')
    } else {
      this.fail('platform-plugin', 'Config Schema JSON: the `pluginType` is not set to `\'platform\'`')
    }

    // Validate name schema property
    if (configSchema.schema?.properties?.name && Object.keys(configSchema.schema.properties.name).length > 0) {
      this.pass('name-setting', 'Config Schema JSON: contains a `name` schema property')
    } else {
      this.fail('name-setting', 'Config Schema JSON: does not contain a `name` schema property')
    }
  }

  private async testDependencies(): Promise<void> {
    // Inspect what the plugin *declares*, not what is present in node_modules:
    // the checker itself installs `homebridge` into the test area, so a
    // folder-presence check would false-positive for every plugin.
    //
    // `homebridge`/`hap-nodejs` must only appear in `devDependencies`. They
    // are disallowed in `dependencies`, `optionalDependencies`,
    // `bundledDependencies`, AND `peerDependencies`/`peerDependenciesMeta` —
    // npm v7+ auto-installs peer dependencies (optional ones included), so a
    // peer dep would still get bundled alongside the plugin even though
    // Homebridge provides it at runtime.
    let packageJSON: PackageJSON
    try {
      packageJSON = await this.readPackageJson()
    } catch (e) {
      this.couldNotCheck('no-bundled-homebridge', `Dependencies: could not read package.json as ${this.handleError(e)}`)
      return
    }

    const declared = {
      ...(packageJSON.dependencies ?? {}),
      ...(packageJSON.optionalDependencies ?? {}),
      ...(packageJSON.peerDependencies ?? {}),
      ...(packageJSON.peerDependenciesMeta ?? {}),
    }
    const bundled = packageJSON.bundledDependencies ?? packageJSON.bundleDependencies
    const bundledList = Array.isArray(bundled)
      ? bundled
      : []

    for (const dep of CheckHomebridgePlugin.CONSTANTS.FORBIDDEN_DEPENDENCIES) {
      if (dep in declared || bundledList.includes(dep)) {
        this.fail('no-bundled-homebridge', `Dependencies: \`${dep}\` must only be in \`devDependencies\` (not \`dependencies\`, \`optionalDependencies\`, \`bundledDependencies\`, or \`peerDependencies\` — npm auto-installs peer deps)`)
      } else {
        this.pass('no-bundled-homebridge', `Dependencies: \`${dep}\` is not declared as a runtime/peer/bundled dependency`)
      }
    }
  }

  /** Let npm choose the version of every dependency, without installing them, for `npm audit`. */
  private async lockDependencies(): Promise<string> {
    const folder = join(this.testPath, 'audit')
    await fs.outputJson(join(folder, 'package.json'), {
      private: true,
      dependencies: {
        [this.packageName]: this.archive
          ? `file:${this.archive}`
          : this.packageVersion,
      },
    })
    execFileSync('npm', [
      'install',
      '--package-lock-only',
      ...CheckHomebridgePlugin.CONSTANTS.NPM_WITHOUT_CODE,
    ], {
      cwd: folder,
      stdio: 'inherit',
      timeout: 5 * 60 * 1000,
    })
    return folder
  }

  private async testSecurityVulnerabilities(): Promise<void> {
    try {
      // Run npm audit to check for vulnerabilities. Optional dependencies are excluded:
      // vulnerabilities in optional-dep build toolchains (e.g. usocket -> node-gyp -> request)
      // are not reachable at runtime and were producing false-positive failures.
      const auditCommand = 'npm audit --omit=optional --json'
      const auditResult = require('node:child_process').execSync(auditCommand, {
        cwd: await this.lockDependencies(),
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        maxBuffer: 100 * 1024 * 1024,
      })

      const audit = JSON.parse(auditResult)
      const vulnerabilities = audit.metadata?.vulnerabilities || {}

      const critical = vulnerabilities.critical || 0
      const high = vulnerabilities.high || 0
      const moderate = vulnerabilities.moderate || 0
      const low = vulnerabilities.low || 0

      if (critical > 0) {
        this.fail('no-critical-vulnerabilities', `Security: found ${critical} critical vulnerabilities in dependencies`)
      }

      if (high > 0) {
        this.review('no-high-vulnerabilities', `Security: found ${high} high-severity vulnerabilities in dependencies`)
      } else {
        this.note('no-high-vulnerabilities', 'pass', 'Security: no high-severity vulnerabilities in dependencies')
      }

      // Report overall status
      if (critical === 0 && high === 0 && moderate === 0 && low === 0) {
        this.pass('no-critical-vulnerabilities', 'Security: no known vulnerabilities in dependencies')
      } else if (critical === 0) {
        this.pass('no-critical-vulnerabilities', `Security: no critical vulnerabilities (${high} high, ${moderate} moderate, ${low} low)`)
      }
    } catch (e) {
      // npm audit returns non-zero exit code when vulnerabilities are found
      // Try to parse the output anyway
      const errorStr = String(e)
      if (errorStr.includes('npm audit')) {
        try {
          const execError = e as { stdout?: Buffer, output?: Buffer }
          const output = execError.stdout?.toString() || execError.output?.toString() || ''
          if (output) {
            const audit = JSON.parse(output)
            const vulnerabilities = audit.metadata?.vulnerabilities || {}
            const critical = vulnerabilities.critical || 0
            const high = vulnerabilities.high || 0
            const moderate = vulnerabilities.moderate || 0
            const low = vulnerabilities.low || 0

            if (critical > 0) {
              this.fail('no-critical-vulnerabilities', `Security: found ${critical} critical vulnerabilities in dependencies`)
            }

            if (high > 0) {
              this.review('no-high-vulnerabilities', `Security: found ${high} high-severity vulnerabilities in dependencies`)
            } else {
              this.note('no-high-vulnerabilities', 'pass', 'Security: no high-severity vulnerabilities in dependencies')
            }

            // Report overall status
            if (critical === 0) {
              this.pass('no-critical-vulnerabilities', `Security: no critical vulnerabilities (${high} high, ${moderate} moderate, ${low} low)`)
            }
          }
        } catch {
          // If we can't parse, skip this test
          console.log('Could not parse npm audit output')
        }
      } else {
        console.log('Could not check the dependencies:', this.handleError(e))
        for (const check of ['no-critical-vulnerabilities', 'no-high-vulnerabilities'] as const) {
          this.note(check, 'error', 'Security: npm could not find every dependency')
        }
      }
    }
  }

  /** Is all code open, and is the plugin free to use? */
  private async testOpenAndFree(): Promise<void> {
    try {
      const { dependencies, optionalDependencies } = await this.readPackageJson()
      const others = notFromNpm({
        ...dependencies,
        ...optionalDependencies,
      })
      this.note('npm-dependencies', others.length
        ? 'problem'
        : 'pass', others.length
        ? `Dependencies: ${others.map(x => `\`${x}\``).join(', ')} must come from npm, and not from a link or a folder`
        : 'Dependencies: all of them come from npm')
    } catch (e) {
      this.note('npm-dependencies', 'error', `Dependencies: could not read package.json as ${this.handleError(e)}`)
    }

    const folder = join(this.testPath, 'node_modules', this.packageName)
    const unreadable: string[] = []
    // Each kind, with the files that speak about it
    const payment = new Map<string, string[]>()
    try {
      for (const entry of await fs.readdir(folder, { recursive: true, withFileTypes: true })) {
        const file = join(entry.parentPath, entry.name)
        const name = file.slice(folder.length + 1)
        if (!entry.isFile() || name.split('/').includes('node_modules')) {
          continue
        }
        const content = await fs.readFile(file)
        if (isProgram(name, content)) {
          unreadable.push(name)
          continue
        }
        const text = content.toString()
        if (RE_CODE_FILE.test(name) && isScrambled(text)) {
          unreadable.push(name)
        }
        for (const kind of findPayment(name, text)) {
          payment.set(kind, [
            ...payment.get(kind) ?? [],
            name,
          ])
        }
      }
    } catch (e) {
      this.note('readable-code', 'error', `Code: could not read the files as ${this.handleError(e)}`)
      return
    }

    const list = (files: string[]) => files.toSorted().slice(0, 3).map(x => `\`${x}\``).join(', ') + (files.length > 3
      ? ` and ${files.length - 3} more`
      : '')
    if (unreadable.length) {
      this.note('readable-code', 'problem', `Code: a person cannot read all of it, as these are ready-made programs or scrambled: ${list(unreadable)}`, unreadable)
    } else {
      this.note('readable-code', 'pass', 'Code: all of it can be read')
    }
    if (payment.size) {
      const found = [...payment].map(([kind, files]) => `${kind} (${list(files)})`).join(', ')
      // Not the files, as those change more often than what an author asks money for
      this.note('free-to-use', 'problem', `Free: all functions of a plugin must be free, but it speaks about ${found}. This can also be about the service of the device maker, which is fine`, [
        ...payment.keys(),
      ])
    } else {
      this.note('free-to-use', 'pass', 'Free: nothing found about paying')
    }
  }

  private async testCodeSafety(): Promise<void> {
    const pluginPath = join(this.testPath, 'node_modules', this.packageName)

    // Patterns that could indicate security issues
    const dangerousPatterns: CodePattern[] = [
      {
        check: 'no-dynamic-code',
        pattern: RE_EVAL,
        message: 'uses eval() which can be a security risk',
        severity: 'high',
      },
      {
        check: 'no-dynamic-code',
        pattern: RE_FUNCTION_CTOR,
        message: 'uses Function constructor which can be a security risk',
        severity: 'high',
      },
      {
        check: 'no-dynamic-require',
        pattern: RE_DYNAMIC_REQUIRE,
        message: 'uses dynamic require() which could load arbitrary code',
        severity: 'medium',
      },
      {
        check: 'no-unsafe-commands',
        pattern: RE_EXEC_UNSAFE,
        message: 'uses exec with potentially unsafe input',
        severity: 'high',
      },
    ]

    const suspiciousFilePatterns: CodePattern[] = [
      {
        check: 'no-secret-files',
        pattern: RE_SSH_DIR,
        message: 'accesses SSH directory',
        severity: 'critical',
      },
      {
        check: 'no-secret-files',
        pattern: RE_AWS_DIR,
        message: 'accesses AWS credentials',
        severity: 'critical',
      },
      {
        check: 'no-secret-files',
        pattern: RE_SSH_KEY,
        message: 'accesses SSH keys',
        severity: 'critical',
      },
      {
        check: 'no-secret-files',
        pattern: RE_SYSTEM_KEYS,
        message: 'accesses the private keys of the computer',
        severity: 'critical',
      },
      {
        check: 'no-env-files',
        pattern: RE_DOT_ENV,
        message: 'accesses environment files',
        severity: 'high',
      },
      {
        check: 'no-secret-files',
        pattern: RE_ETC_PASSWD,
        message: 'accesses system files',
        severity: 'critical',
      },
    ]

    try {
      // Get all JS/TS files in the plugin
      const files = await this.getAllCodeFiles(pluginPath)
      const findings: { check: CheckId, file: string, message: string, severity: string }[] = []

      for (const file of files) {
        try {
          const content = (await fs.readFile(file, 'utf8')).replace(RE_COMMENT_LINE, '')
          const relativePath = file.replace(`${pluginPath}/`, '')

          // Skip minified files, dependencies, and tests that cannot run
          if (relativePath.includes('node_modules/') || relativePath.includes('.min.') || RE_TS_TEST.test(relativePath)) {
            continue
          }

          // Check for dangerous code patterns
          for (const { check, pattern, message, severity } of dangerousPatterns) {
            if (pattern.test(content)) {
              findings.push({
                check,
                file: relativePath,
                message,
                severity: severity || 'medium',
              })
            }
          }

          // Check for suspicious file access
          const used = relativePath === 'config.schema.json'
            ? withoutTexts(content)
            : content
          for (const { check, pattern, message, severity } of suspiciousFilePatterns) {
            if (pattern.test(used)) {
              findings.push({
                check,
                file: relativePath,
                message,
                severity: severity || 'high',
              })
            }
          }
        } catch {
          // Skip files we can't read
        }
      }

      // A person looks at all of these. They do not stop the plugin by themselves
      const criticalFindings = findings.filter(f => f.severity === 'critical')
      const highFindings = findings.filter(f => f.severity === 'high')
      const mediumFindings = findings.filter(f => f.severity === 'medium')

      if (criticalFindings.length > 0) {
        const patterns = [
          ...new Set(criticalFindings.map(f => f.message)),
        ]
        for (const pattern of patterns) {
          const files = criticalFindings.filter(f => f.message === pattern)
          const fileList = [
            ...new Set(files.map(f => f.file)),
          ].slice(0, 2).join(', ')
          const moreFiles = files.length > 2
            ? ` and ${files.length - 2} more`
            : ''
          this.review(files[0].check, `Security [Critical]: ${pattern} in ${fileList}${moreFiles}`, files.map(f => f.file))
        }
      }

      if (highFindings.length > 0) {
        const patterns = [
          ...new Set(highFindings.map(f => f.message)),
        ]
        for (const pattern of patterns) {
          const files = highFindings.filter(f => f.message === pattern)
          const fileList = [
            ...new Set(files.map(f => f.file)),
          ].slice(0, 2).join(', ')
          const moreFiles = files.length > 2
            ? ` and ${files.length - 2} more`
            : ''
          this.review(files[0].check, `Security: ${pattern} in ${fileList}${moreFiles}`, files.map(f => f.file))
        }
      }

      if (mediumFindings.length > 0) {
        const patterns = [
          ...new Set(mediumFindings.map(f => f.message)),
        ]
        for (const pattern of patterns) {
          const files = mediumFindings.filter(f => f.message === pattern)
          const count = files.length
          this.review(files[0].check, `Security: ${pattern} found in ${count} file${count > 1
            ? 's'
            : ''}`, files.map(f => f.file))
        }
      }

      for (const { check } of [
        ...dangerousPatterns,
        ...suspiciousFilePatterns,
      ]) {
        if (!findings.some(f => f.check === check)) {
          this.note(check, 'pass', 'Security: nothing found in the code')
        }
      }

      // Report overall status
      if (findings.length === 0) {
        this.passed.push('Security: no unsafe code patterns detected')
      } else {
        this.passed.push('Security: a person has to look at some code')
      }
    } catch (e) {
      // Don't fail the whole test if we can't scan
      console.log('Could not scan for code safety:', this.handleError(e))
      this.note('no-secret-files', 'error', `Security: could not read the code as ${this.handleError(e)}`)
    }
  }

  /** Only a question for the developer. It never stops a plugin, also not when this does not work. */
  private async readAccessoryIds(): Promise<void> {
    const check = 'stable-accessory-id'
    const folder = join(this.testPath, 'node_modules', this.packageName)
    const until = Date.now() + CheckHomebridgePlugin.CONSTANTS.READ_IDS_TIMEOUT
    const found: Array<{ place: string, line: string }> = []
    for (const path of (await this.getAllCodeFiles(folder)).toSorted()) {
      const file = path.slice(folder.length + 1)
      if (!RE_CODE_FILE.test(file) || RE_NO_ACCESSORIES.test(file)) {
        continue
      }
      try {
        for (const { line, code } of findChangingIds(await fs.readFile(path, 'utf8'), until)) {
          found.push({
            place: `${file}:${line}`,
            // The code can have a "`" in it, so there are two around it
            line: `    - \`${file.replaceAll('`', '\'')}\`, line ${line}: \`\` ${code.replaceAll('``', '\'\'').slice(0, 150)} \`\``,
          })
        }
      } catch (e) {
        console.log(`Could not look for accessory IDs in ${file}: ${this.handleError(e)}`)
      }
    }
    if (!found.length) {
      this.note(check, 'pass', 'Code: found no accessory ID that is made from a name or an address')
      return
    }
    this.note(check, 'problem', [
      'Can the ID of an accessory change? It looks as if it is made from a name or an address here:',
      ...found.slice(0, 3).map(x => x.line),
      ...(found.length > 3
        ? [`    - and ${found.length - 3} more`]
        : []),
      '',
      '    When a user changes that name or address, the Home app gets a new accessory. The old one is gone, with its room and its automations. An ID that stays the same is better, such as one from the serial number. Is your plugin already in use? Then keep the old IDs for the accessories that are already there.',
      '',
      '    Please look at this. See [how to make an ID that stays the same](https://developers.homebridge.io/#/certification/common-mistakes#a-small-change-in-the-settings-makes-a-new-accessory).',
    ].join('\n'), found.slice(0, 20).map(x => x.place))
  }

  private async testPermissions(): Promise<void> {
    try {
      const packageJsonPath = join(this.testPath, 'node_modules', this.packageName, 'package.json')
      const packageJson = await fs.readJson(packageJsonPath) as PackageJSON

      const issues: string[] = []

      // Check for suspicious scripts that might elevate privileges
      if (packageJson.scripts) {
        const suspiciousScripts = [
          'preinstall',
          'install',
          'postinstall',
          'preuninstall',
          'postuninstall',
        ]

        for (const scriptName of suspiciousScripts) {
          const script = packageJson.scripts[scriptName]
          if (script) {
            if (script.includes('sudo')) {
              issues.push(`${scriptName} script requires sudo`)
            }
            if (script.includes('chmod 777') || script.includes('chmod -R 777')) {
              issues.push(`${scriptName} script sets overly permissive file permissions`)
            }
            if (script.includes('curl') || script.includes('wget')) {
              if (script.includes('| sh') || script.includes('| bash')) {
                issues.push(`${scriptName} script downloads and executes remote code`)
              }
            }
          }
        }
      }

      // A person looks at these
      if (issues.length > 0) {
        this.review('no-script-privileges', `Security: permission/privilege concerns detected - ${issues.join(', ')}`)
        this.passed.push('Security: a person has to look at some permissions')
      } else {
        this.pass('no-script-privileges', 'Security: no privilege escalation attempts detected')
      }
    } catch (e) {
      console.log('Could not check permissions:', this.handleError(e))
    }
  }

  private async getAllCodeFiles(dir: string): Promise<string[]> {
    const files: string[] = []

    async function walk(currentDir: string) {
      try {
        const entries = await fs.readdir(currentDir, { withFileTypes: true })

        for (const entry of entries) {
          const fullPath = join(currentDir, entry.name)

          if (entry.isDirectory()) {
            // Skip dependency/VCS/test-artifact dirs, but NOT `dist` — many
            // plugins publish only compiled code there and it is the real
            // surface to scan. Nested `node_modules` is still skipped so we
            // don't scan bundled dependencies.
            if (!['node_modules', '.git', 'coverage'].includes(entry.name)) {
              await walk(fullPath)
            }
          } else if (entry.isFile()) {
            // Include JS, TS, and JSON files
            if (RE_SOURCE_FILE.test(entry.name) && !entry.name.includes('.min.')) {
              files.push(fullPath)
            }
          }
        }
      } catch {
        // Skip directories we can't read
      }
    }

    await walk(dir)
    return files
  }

  private async saveResults(): Promise<void> {
    const results: TestResults = {
      failed: this.failed,
      passed: this.passed,
      manualReview: this.manualReview,
      version: this.packageVersion,
      detailedFailures: this.detailedFailures,
      httpRequests: this.allHttpRequests,
      findings: this.findings,
      pluginAlias: this.configSchema?.pluginAlias ?? '',
      configSchema: this.configSchema,
      supportedSystems: this.supportedSystems,
      supportedProcessors: this.supportedProcessors,
      gitHub: this.gitHubRepo && this.gitHubAuthor
        ? {
            author: this.gitHubAuthor,
            repo: this.gitHubRepo,
            directory: this.gitHubDirectory,
            npmVersion: this.npmLatestVersion || '',
          }
        : undefined,
    }

    try {
      await fs.writeJson(this.resultsPath, results)
    } catch (e) {
      // If we can't write to the results path, output to console in debug mode
      if (process.env.DEBUG) {
        console.log('Could not write results file, showing results in console:')
        console.log(JSON.stringify(results, null, 2))
      }
    }
  }

  private displayResults(): void {
    console.log(`\n${'='.repeat(60)}`)

    if (this.failed.length > 0) {
      console.log('\n🔴 The following checks failed:\n')
      for (const failure of this.failed) {
        console.log(`- ${failure}`)
      }
    }

    if (this.passed.length > 0) {
      console.log('\n✅ The following checks passed:\n')
      for (const pass of this.passed) {
        console.log(`- ${pass}`)
      }
    }

    console.log(`\n${'='.repeat(60)}`)
  }

  private async testRuntimeBehavior(): Promise<void> {
    if (!this.configSchema) {
      this.failed.push('Runtime: config schema not available, skipping runtime tests')
      return
    }

    // First, ensure Homebridge is installed
    await this.installHomebridge()

    const scenarios = this.generateTestScenarios()

    for (const scenario of scenarios) {
      const result = await this.runHomebridgeTestScenario(scenario)

      // Collect HTTP requests from this scenario
      if (result && result.httpRequests) {
        this.allHttpRequests.push(...result.httpRequests)
      }

      // Check for suspicious file access
      if (result && result.suspiciousFileAccess && result.suspiciousFileAccess.length > 0) {
        const accessedPaths = result.suspiciousFileAccess.map(a => a.path || a.command).join(', ')
        this.failed.push(`Security: Runtime - suspicious file/command access detected in scenario "${scenario.name}": ${accessedPaths}`)
        this.note('no-secret-files', 'problem', `Security: the plugin used these files or commands while it ran: ${accessedPaths}`, result.suspiciousFileAccess.map(a => a.path || a.command))
      }

      // Collect writes outside the Homebridge storage directory
      this.collectDiskWrites(result?.diskWrites)
    }

    // Without a problem, the part without internet still looks at the debug lines
    if (this.secretsInLog.size) {
      this.noteSecrets()
    }

    // A person looks at writes outside the storage directory (criteria: plugins
    // should only write inside the Homebridge storage directory).
    if (this.diskWritePaths.size > 0) {
      const paths = [...this.diskWritePaths].slice(0, 8).join(', ')
      const more = this.diskWritePaths.size > 8
        ? ` and ${this.diskWritePaths.size - 8} more`
        : ''
      this.review(
        'writes-in-storage',
        `Disk Writes: plugin wrote outside the Homebridge storage directory: ${paths}${more}. `
        + 'Plugins should only write to the Homebridge storage path (e.g. via `api.user.storagePath()`).',
        [...this.diskWritePaths],
      )
    } else {
      this.note('writes-in-storage', 'pass', 'Disk Writes: nothing was written outside the Homebridge storage directory')
    }

    // Shutdown / reload safety (catches missing `api.on('shutdown')`,
    // leaked timers, and sockets that keep a port bound after a restart).
    await this.testShutdownAndReload()
  }

  private noteShutdown(outcome: Outcome, message: string): void {
    this.note('clean-shutdown', outcome, message)
    this.note('frees-port', outcome, message)
  }

  /**
   * Start Homebridge with a working config, SIGTERM it, and check it exits
   * cleanly; then start it again on the same port to detect a leaked
   * server/socket/timer that keeps the port bound after shutdown.
   */
  private async testShutdownAndReload(): Promise<void> {
    const baseConfig = this.generateFullValidConfig() || this.generateMinimalRequiredConfig()
    if (!baseConfig) {
      this.noteShutdown('skipped', 'Runtime: there are no settings to test a restart with')
      return
    }

    const port = CheckHomebridgePlugin.CONSTANTS.HOMEBRIDGE_PORT_BASE + 900
    const storagePath = join(this.storageRoot, `homebridge-shutdown-${Date.now()}`)

    try {
      await fs.mkdirp(storagePath)
      const hbConfig = this.generateHomebridgeConfig(
        {
          name: 'shutdown',
          config: baseConfig,
          expectStartup: true,
          description: 'shutdown/reload safety',
        },
        port,
      )
      await fs.writeJson(join(storagePath, 'config.json'), hbConfig, { spaces: 2 })
      await this.giveToPlugin(storagePath)

      const first = await this.runShutdownInstance(storagePath, false)
      if (!first.started) {
        // Could not start with this config; startup is already covered by the
        // scenario tests, so don't double-penalise here.
        console.log('Shutdown test skipped - Homebridge did not start with generated config')
        this.noteShutdown('skipped', 'Runtime: Homebridge did not start, so a restart could not be tested')
        return
      }

      if (first.exitedCleanly) {
        this.pass('clean-shutdown', `Runtime: plugin shuts down cleanly within ${CheckHomebridgePlugin.CONSTANTS.GRACEFUL_SHUTDOWN_TIMEOUT / 1000}s of SIGTERM`)
      } else {
        this.review(
          'clean-shutdown',
          `Runtime: Homebridge did not exit within ${CheckHomebridgePlugin.CONSTANTS.GRACEFUL_SHUTDOWN_TIMEOUT / 1000}s of SIGTERM and had to be force-killed. `
          + 'This usually means the plugin leaks a timer, interval, open socket or serial handle and does not register an `api.on(\'shutdown\')` cleanup handler.',
        )
      }

      const second = await this.runShutdownInstance(storagePath, true)
      if (second.portConflict) {
        this.fail(
          'frees-port',
          'Runtime: a port was still in use when Homebridge restarted, indicating the plugin leaks a server/socket/timer on shutdown. '
          + 'Add an `api.on(\'shutdown\')` handler that closes connections and clears timers.',
        )
      } else if (second.started) {
        this.pass('frees-port', 'Runtime: plugin restarts cleanly without port conflicts')
      } else {
        this.note('frees-port', 'error', 'Runtime: Homebridge did not start again after a restart')
      }
    } catch (e) {
      console.log('Could not run shutdown/reload test:', this.handleError(e))
      this.noteShutdown('error', `Runtime: the restart could not be tested as ${this.handleError(e)}`)
    } finally {
      if (await fs.pathExists(storagePath)) {
        await fs.remove(storagePath)
      }
    }
  }

  /**
   * Run a single Homebridge instance for the shutdown/reload test.
   * - When `watchPortConflict` is false: wait until started, SIGTERM it, and
   *   measure whether it exits before GRACEFUL_SHUTDOWN_TIMEOUT.
   * - When true: just start it and watch the logs for an address-in-use
   *   error (a leaked listener from the previous run).
   */
  private runShutdownInstance(
    storagePath: string,
    watchPortConflict: boolean,
  ): Promise<{ started: boolean, exitedCleanly: boolean, portConflict: boolean }> {
    return new Promise((resolve) => {
      const startedPatterns = this.buildPluginLoadedPatterns()
      const portConflictRe = /eaddrinuse|address already in use|port \d+ is already in use/i
      let proc: ChildProcess | null = null
      let resolved = false
      let started = false
      let exitedCleanly = false
      let portConflict = false
      let graceTimer: ReturnType<typeof setTimeout> | undefined
      let overallTimer: ReturnType<typeof setTimeout>
      let startupTimer: ReturnType<typeof setTimeout>

      const done = (): void => {
        if (resolved) {
          return
        }
        resolved = true
        clearTimeout(overallTimer)
        clearTimeout(startupTimer)
        if (graceTimer) {
          clearTimeout(graceTimer)
        }
        if (proc && !proc.killed) {
          proc.kill('SIGKILL')
        }
        resolve({ started, exitedCleanly, portConflict })
      }

      overallTimer = setTimeout(done, CheckHomebridgePlugin.CONSTANTS.RUNTIME_TEST_TIMEOUT)

      // If it never reaches a "started" signal, give up after the normal
      // startup window.
      startupTimer = setTimeout(() => {
        if (!started) {
          done()
        }
      }, CheckHomebridgePlugin.CONSTANTS.HOMEBRIDGE_STARTUP_TIMEOUT)

      const onStarted = (): void => {
        if (started) {
          return
        }
        started = true
        clearTimeout(startupTimer)

        if (watchPortConflict) {
          // It came up fine on the reused port — no leaked listener.
          setTimeout(done, 1500)
          return
        }

        // Ask it to shut down and time how long it takes to exit.
        proc?.kill('SIGTERM')
        graceTimer = setTimeout(() => {
          exitedCleanly = false
          done()
        }, CheckHomebridgePlugin.CONSTANTS.GRACEFUL_SHUTDOWN_TIMEOUT)
      }

      const handle = (output: string): void => {
        if (watchPortConflict && portConflictRe.test(output)) {
          portConflict = true
          done()
          return
        }
        if (output.includes('Homebridge is running on port')
          || output.includes('Setup Payload:')
          || output.includes('Scan this code with your HomeKit app')
          || output.includes('[HB Supervisor] Started Homebridge')
          || startedPatterns.some(re => re.test(output))) {
          onStarted()
        }
      }

      try {
        proc = spawn('node', ['node_modules/.bin/homebridge', '-U', storagePath], {
          ...this.asPlugin({ HB_STORAGE_PATH: storagePath }),
          stdio: 'pipe',
        })

        proc.stdout?.on('data', (d: Buffer) => handle(d.toString()))
        proc.stderr?.on('data', (d: Buffer) => handle(d.toString()))

        proc.on('close', () => {
          if (started && !watchPortConflict && graceTimer) {
            // Exited after our SIGTERM and before the grace timer fired.
            exitedCleanly = true
          }
          done()
        })
        proc.on('error', () => done())
      } catch {
        done()
      }
    })
  }

  /**
   * Install `homebridge` into the test area once, idempotently.
   *
   * `homebridge` is a peer dependency, so it isn't pulled in by installing
   * the plugin. It must be present before we import the plugin's entry
   * (plugins legitimately import runtime values from `homebridge`), not just
   * for the later runtime tests — otherwise the initializer import fails with
   * "Cannot find package 'homebridge'" and every downstream check is skipped.
   */
  private async ensureHomebridgeInstalled(): Promise<void> {
    if (this.homebridgeInstalled) {
      return
    }

    if (await fs.pathExists(join(this.testPath, 'node_modules', 'homebridge', 'package.json'))) {
      this.homebridgeInstalled = true
      return
    }

    console.log('Installing Homebridge...')
    await new Promise<void>((resolve, reject) => {
      const proc = spawn('npm', ['install', 'homebridge@latest'], {
        ...this.asPlugin(),
        stdio: 'inherit',
      })

      let settled = false
      let timer: ReturnType<typeof setTimeout>
      const finish = (fn: () => void): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        fn()
      }

      timer = setTimeout(() => {
        proc.kill('SIGKILL')
        finish(() => reject(new Error('Homebridge install timed out')))
      }, 5 * 60 * 1000)

      proc.on('error', err => finish(() => reject(err instanceof Error
        ? err
        : new Error(String(err)))))
      proc.on('close', (code) => {
        finish(() => {
          if (code === 0) {
            this.homebridgeInstalled = true
            resolve()
          } else {
            reject(new Error(`Homebridge installation failed with code ${code}`))
          }
        })
      })
    })
  }

  private async installHomebridge(): Promise<void> {
    try {
      console.log('Ensuring Homebridge is installed for runtime testing...')
      await this.ensureHomebridgeInstalled()
      this.passed.push('Runtime: homebridge installed successfully')
    } catch (e) {
      this.couldNotCheck('starts-with-settings', `Runtime: failed to install homebridge - ${this.handleError(e)}`)
      throw e
    }
  }

  private generateTestScenarios(): RuntimeTestScenario[] {
    const scenarios: RuntimeTestScenario[] = []
    const seenConfigs = new Set<string>()

    // Helper function to add scenario if config is unique
    const addUniqueScenario = (scenario: RuntimeTestScenario) => {
      const configKey = JSON.stringify(scenario.config, Object.keys(scenario.config || {}).sort())
      if (!seenConfigs.has(configKey)) {
        seenConfigs.add(configKey)
        scenarios.push(scenario)
      }
    }

    // Test 1: No plugin configuration (Homebridge should start but plugin shouldn't load)
    addUniqueScenario({
      name: 'no config',
      config: undefined,
      expectStartup: true, // Homebridge should start, just without the plugin
      expectPluginToLoad: false, // Plugin should NOT be loaded
      description: 'homebridge should start without plugin configuration and plugin should not load',
    })

    // The settings below are for a platform. An accessory plugin ignores them, and `platform-plugin` already reports it
    if (this.isAccessoryPlugin()) {
      this.note('starts-with-settings', 'skipped', 'Runtime: only a platform plugin can be started with settings')
      return scenarios
    }

    // Test 2: Minimal config with just platform property
    if (this.configSchema?.pluginAlias) {
      addUniqueScenario({
        name: 'platform only',
        config: {
          platform: this.configSchema.pluginAlias,
        },
        expectStartup: true,
        expectPluginToLoad: true,
        description: 'plugin should start with just platform property',
      })
    }

    // Test 3: Minimal required configuration
    const minimalConfig = this.generateMinimalRequiredConfig()
    if (minimalConfig) {
      addUniqueScenario({
        name: 'minimal required',
        config: minimalConfig,
        expectStartup: true,
        expectPluginToLoad: true,
        description: 'plugin should start with minimal required configuration',
      })
    }

    // Test 4: Full valid configuration
    const fullConfig = this.generateFullValidConfig()
    if (fullConfig) {
      addUniqueScenario({
        name: 'full config',
        config: fullConfig,
        expectStartup: true,
        expectPluginToLoad: true,
        description: 'plugin should start with comprehensive configuration',
      })
    }

    return scenarios
  }

  private isAccessoryPlugin(): boolean {
    return this.configSchema?.pluginType === 'accessory'
  }

  private generateMinimalRequiredConfig(): any | null {
    if (this.isAccessoryPlugin() || !this.configSchema?.schema?.properties || !this.configSchema.pluginAlias) {
      return null
    }

    const config: any = {
      platform: this.configSchema.pluginAlias,
    }

    // Add required properties with default values
    const schema = this.configSchema.schema
    const properties = schema.properties || {}

    // Handle both formats: schema.required array and individual property.required=true
    const requiredFromArray = Array.isArray(schema.required)
      ? schema.required
      : []
    const requiredFromProperties: string[] = []

    // Find properties marked with required: true
    for (const [propName, propSchema] of Object.entries(properties)) {
      if (typeof propSchema === 'object' && propSchema && (propSchema as any).required === true) {
        requiredFromProperties.push(propName)
      }
    }

    // Combine both sources of required properties
    const allRequired = [
      ...new Set([
        ...requiredFromArray,
        ...requiredFromProperties,
      ]),
    ]

    for (const prop of allRequired) {
      if (prop === 'platform') {
        continue
      } // Already added

      const propSchema = properties[prop]
      const value = propSchema
        ? this.getDefaultValueForProperty(propSchema, prop)
        : undefined
      if (value !== undefined) {
        config[prop] = value
      }
    }

    return config
  }

  /** Nothing when the schema does not say what it is. The settings screen never saves `null` for that, so we don't either. */
  private getDefaultValueForProperty(propSchema: any, propName = ''): any {
    if (propSchema.default !== undefined) {
      return propSchema.default
    }

    // Handle oneOf (similar to enum) for minimal required config too
    if (propSchema.oneOf && Array.isArray(propSchema.oneOf) && propSchema.oneOf.length > 0) {
      const firstOption = propSchema.oneOf[0]
      if (firstOption.enum && Array.isArray(firstOption.enum) && firstOption.enum.length > 0) {
        return firstOption.enum[0]
      }
      if (firstOption.const !== undefined) {
        return firstOption.const
      }
    }

    switch (propSchema.type) {
      case 'string':
        return this.resolveStringValue(propSchema, this.getBaseValueForPropertyName(propName, propSchema))
      case 'number':
      case 'integer':
        return propSchema.minimum || 1
      case 'boolean':
        return false
      case 'array':
        return []
      case 'object':
        return {}
      default:
        return undefined
    }
  }

  /** With `debug`, the plugin also writes everything it can to the log. */
  private generateFullValidConfig(debug = false): any | null {
    if (this.isAccessoryPlugin() || !this.configSchema?.schema?.properties || !this.configSchema.pluginAlias) {
      return null
    }

    const config: any = {
      platform: this.configSchema.pluginAlias,
    }

    const schema = this.configSchema.schema
    const properties = schema.properties || {}

    // Add ALL properties from schema (not just required ones)
    for (const [propName, propSchema] of Object.entries(properties)) {
      if (propName === 'platform') {
        continue
      } // Already added

      const value = this.getFullValueForProperty(propSchema as any, propName, debug)
      if (value !== undefined) {
        config[propName] = value
      }
    }

    return config
  }

  /** Nothing when the schema does not say what it is, as in `getDefaultValueForProperty`. */
  private getFullValueForProperty(propSchema: any, propName: string, debug = false): any {
    if (debug && propSchema.type === 'boolean' && RE_DEBUG_NAME.test(propName)) {
      return true
    }
    if (debug && propName.toLowerCase().includes('log')) {
      const choices = [
        propSchema,
        ...propSchema.oneOf ?? [],
      ].flatMap(x => x.enum ?? x.const ?? [])
      if (choices.includes('debug')) {
        return 'debug'
      }
    }

    // An empty password is not used, so it can never be in the log
    const isSecret = this.holdsSecret(propName, propSchema)

    // Use explicit defaults first
    if (propSchema.default !== undefined && !(isSecret && propSchema.default === '')) {
      return propSchema.default
    }

    // Use examples if available
    if (!isSecret && propSchema.examples && Array.isArray(propSchema.examples) && propSchema.examples.length > 0) {
      return propSchema.examples[0]
    }

    // Handle oneOf (similar to enum)
    if (propSchema.oneOf && Array.isArray(propSchema.oneOf) && propSchema.oneOf.length > 0) {
      const firstOption = propSchema.oneOf[0]
      if (firstOption.enum && Array.isArray(firstOption.enum) && firstOption.enum.length > 0) {
        return firstOption.enum[0]
      }
      if (firstOption.const !== undefined) {
        return firstOption.const
      }
    }

    // Generate realistic values based on property name and type
    switch (propSchema.type) {
      case 'string': {
        // Respects enum/format/pattern/length so the generated config passes
        // the plugin's own validation instead of hitting its reject path.
        return this.resolveStringValue(propSchema, this.getBaseValueForPropertyName(propName, propSchema))
      }

      case 'number':
      case 'integer':
        if (propName.toLowerCase().includes('port')) {
          return 8080
        }
        if (propName.toLowerCase().includes('timeout')) {
          return 30
        }
        if (propName.toLowerCase().includes('interval') || propName.toLowerCase().includes('poll')) {
          return 60
        }
        if (propName.toLowerCase().includes('temperature')) {
          return 22
        }
        return propSchema.minimum || propSchema.maximum || 1

      case 'boolean':
        // Default to false for debug/verbose options, true for enabled features
        if (propName.toLowerCase().includes('debug') || propName.toLowerCase().includes('verbose')) {
          return false
        }
        return propName.toLowerCase().includes('enable') || propName.toLowerCase().includes('active')

      case 'array':
        // Generate a sample array with one item
        if (propSchema.items) {
          const sampleItem = this.getFullValueForProperty(propSchema.items, 'item', debug)
          return sampleItem === undefined
            ? []
            : [sampleItem]
        }
        return []

      case 'object':
        // Generate a sample object based on properties
        if (propSchema.properties) {
          const obj: any = {}
          for (const [subPropName, subPropSchema] of Object.entries(propSchema.properties)) {
            const value = this.getFullValueForProperty(subPropSchema as any, subPropName, debug)
            if (value !== undefined) {
              obj[subPropName] = value
            }
          }
          return obj
        }
        return {}

      default:
        return undefined
    }
  }

  /** A valid sample value for a known JSON-Schema `format`, or null. */
  private valueForFormat(format: string): string | null {
    switch (format) {
      case 'email': return 'test@example.com'
      case 'ipv4': return '192.168.1.100'
      case 'ipv6': return '::1'
      case 'hostname': return 'example.com'
      case 'uri':
      case 'url': return 'https://example.com'
      case 'uuid': return '123e4567-e89b-12d3-a456-426614174000'
      case 'date-time': return new Date().toISOString()
      case 'date': return '2024-01-01'
      case 'time': return '12:00:00'
      case 'mac':
      case 'macaddress': return 'AA:BB:CC:DD:EE:FF'
      default: return null
    }
  }

  /**
   * Best-effort generator for a string that satisfies a regex `pattern`.
   * Handles the common subset (anchors, literals, `\d \w \s .`, `[...]`
   * classes, `(...)`/alternation, `{n,m} + * ?` quantifiers). The result is
   * always validated against the real RegExp — if it doesn't match we return
   * null and the caller falls back, so this can never make things worse.
   */
  private generateFromPattern(pattern: string, depth = 0): string | null {
    if (depth > 4) {
      return null
    }
    try {
      const src = pattern.replace(/^\^/, '').replace(/\$$/, '')
      let i = 0
      let out = ''
      const MAX = 64

      const classChar = (cls: string): string => {
        if (cls.includes('\\d') || /0-9/.test(cls)) {
          return '5'
        }
        if (/a-z/i.test(cls) || cls.includes('\\w')) {
          return 'a'
        }
        const literal = cls.replace(/\\./g, '').match(/[^^\-\]]/)
        return literal ? literal[0] : 'a'
      }

      const expand = (atom: string): string => {
        switch (atom) {
          case '\\d': return '5'
          case '\\w': return 'a'
          case '\\s': return ' '
          case '.': return 'a'
          default: return atom.length === 2 && atom[0] === '\\'
            ? atom[1]
            : atom
        }
      }

      while (i < src.length && out.length < MAX) {
        let atom = ''
        const c = src[i]

        if (c === '\\') {
          atom = src.slice(i, i + 2)
          i += 2
        } else if (c === '[') {
          const end = src.indexOf(']', i + 1)
          if (end === -1) {
            atom = '['
            i += 1
          } else {
            atom = classChar(src.slice(i + 1, end))
            i = end + 1
          }
        } else if (c === '(') {
          const end = src.indexOf(')', i + 1)
          if (end === -1) {
            i += 1
            continue
          }
          const inner = src.slice(i + 1, end).replace(/^\?:/, '').split('|')[0]
          atom = this.generateFromPattern(inner, depth + 1) ?? inner.replace(/[\\^$.*+?()[\]{}|]/g, '')
          i = end + 1
        } else if (c === '|') {
          break // top-level alternation: first alternative is enough
        } else {
          atom = c
          i += 1
        }

        let count = 1
        const q = src[i]
        if (q === '{') {
          const end = src.indexOf('}', i + 1)
          if (end !== -1) {
            count = Math.max(Number.parseInt(src.slice(i + 1, end).split(',')[0], 10) || 1, 1)
            i = end + 1
          }
        } else if (q === '+') {
          count = 2
          i += 1
        } else if (q === '*') {
          count = 0
          i += 1
        } else if (q === '?') {
          count = 1
          i += 1
        }

        const unit = atom.length > 1 && atom[0] !== '\\'
          ? atom
          : expand(atom)
        out += unit.repeat(Math.max(0, Math.min(count, 16)))
      }

      if (out && new RegExp(pattern).test(out)) {
        return out
      }
      return null
    } catch {
      return null
    }
  }

  /**
   * Resolve a string value that respects `enum`, `format`, `pattern` and
   * length constraints, so generated test configs pass the plugin's own
   * validation instead of exercising its "bad config" path.
   */
  private resolveStringValue(propSchema: any, base: string): string {
    if (Array.isArray(propSchema.enum) && propSchema.enum.length > 0) {
      return propSchema.enum[0]
    }

    let value = base

    if (typeof propSchema.format === 'string') {
      const formatted = this.valueForFormat(propSchema.format.toLowerCase())
      if (formatted !== null) {
        value = formatted
      }
    }

    if (typeof propSchema.pattern === 'string' && propSchema.pattern) {
      let matches = true
      try {
        matches = new RegExp(propSchema.pattern).test(value)
      } catch {
        matches = true // unparseable pattern — leave value as-is
      }
      if (!matches) {
        const generated = this.generateFromPattern(propSchema.pattern)
        if (generated !== null) {
          value = generated
        }
      }
    }

    // Only adjust for length when there is no pattern (padding/truncating a
    // pattern-matched value would usually break the pattern).
    if (!propSchema.pattern) {
      if (typeof propSchema.minLength === 'number' && value.length < propSchema.minLength) {
        value = value.padEnd(propSchema.minLength, '0123456789abcdef')
      }
      if (typeof propSchema.maxLength === 'number' && value.length > propSchema.maxLength) {
        value = value.substring(0, propSchema.maxLength)
      }
    }

    return value
  }

  /** A setting such as `privateKey` can also be the place of the file with the key, which is fine to have in the log */
  private holdsSecret(propName: string, propSchema: any): boolean {
    return propSchema.type === 'string'
      && RE_SECRET_NAME.test(propName)
      && ![
        propSchema.placeholder,
        propSchema.default,
        ...[propSchema.examples ?? []].flat(),
      ]
        .some(x => typeof x === 'string' && RE_FILE_PLACE.test(x))
  }

  private getBaseValueForPropertyName(propName: string, propSchema: any = { type: 'string' }): string {
    if (this.holdsSecret(propName, propSchema)) {
      return `${CheckHomebridgePlugin.CONSTANTS.FAKE_SECRET}${propName.replace(/[\W_]/g, '')}`
    }
    // Generate realistic values based on common property names
    if (propName.toLowerCase().includes('username') || propName.toLowerCase().includes('user')) {
      return 'testuser@example.com'
    }
    // Such as `ip`, `ipAddress`, `device_ip` and `deviceIP`, but not `description`
    if (/^ip(?![a-z])|^ip_?addr|[a-z]I[pP](?![a-z])|_ip(?![a-z])/.test(propName)) {
      return '192.168.1.100'
    }
    if (propName.toLowerCase().includes('host') || propName.toLowerCase().includes('server')) {
      return '192.168.1.100'
    }
    if (propName.toLowerCase().includes('email')) {
      return 'test@example.com'
    }
    if (propName.toLowerCase().includes('url') || propName.toLowerCase().includes('endpoint')) {
      return 'https://api.example.com'
    }
    if (propName.toLowerCase().includes('token') || propName.toLowerCase().includes('key')) {
      return 'test-api-key-12345'
    }
    return CheckHomebridgePlugin.CONSTANTS.TEST_VALUE
  }

  /**
   * Build the log signals that mean "this plugin's platform/accessory was
   * actually initialised" — i.e. constructed from config, NOT merely
   * discovered on disk.
   *
   * This must stay init-time only. Discovery/registration lines such as
   * "Loaded plugin: <pkg>" or "Registering platform '<pkg>.<alias>'" are
   * emitted by Homebridge for every installed plugin even when it has no
   * config, so matching those would make the "no config" scenario (which
   * expects the plugin NOT to load) wrongly report it as loaded.
   *
   * `Initializing <alias> platform` is a Homebridge *core* line emitted only
   * when a configured platform is constructed, so it does not depend on
   * plugin-specific log wording and never fires without config.
   */
  private buildPluginLoadedPatterns(): RegExp[] {
    const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const alias = this.configSchema?.pluginAlias
      ? esc(this.configSchema.pluginAlias)
      : ''

    if (!alias) {
      return []
    }

    return [
      new RegExp(`Initializing ${alias} (?:platform|accessory)`, 'i'),
      // Homebridge prefixes an *instantiated* platform's own log lines with
      // its name; only appears once the platform is constructed from config.
      new RegExp(`^\\s*\\[${alias}\\]`, 'm'),
    ]
  }

  private async runHomebridgeTestScenario(scenario: RuntimeTestScenario): Promise<TestResult | null> {
    const check: CheckId = scenario.check ?? (scenario.config
      ? 'starts-with-settings'
      : 'starts-without-settings')
    console.log(`\nTesting scenario: ${scenario.name}`)
    if (scenario.config) {
      console.log('Plugin configuration:')
      console.log(JSON.stringify(scenario.config, null, 2))
    } else {
      console.log('Plugin configuration: (none - testing Homebridge without plugin)')
    }

    try {
      const result = await this.runRealHomebridgeTest(scenario)
      this.findSecrets(result.logs)

      // Check both startup and plugin loading expectations
      const startupOk = scenario.expectStartup
        ? result.success
        : !result.success
      const pluginLoadingOk = scenario.expectPluginToLoad === undefined
        || (scenario.expectPluginToLoad === result.pluginLoaded)

      if (startupOk && pluginLoadingOk) {
        this.pass(check, `Runtime: ${scenario.name} - ${scenario.description}`)
        console.log(`${scenario.name}: PASSED`)
      } else if (scenario.expectStartup && !result.success) {
        const failureMessage = `Runtime: ${scenario.name} - expected startup but failed - ${result.error}`
        this.fail(check, failureMessage)

        // Add detailed failure information
        this.detailedFailures.push({
          message: failureMessage,
          config: scenario.config,
          scenario: scenario.name,
          isRuntimeFailure: true,
          isNetworkResilienceTest: check === 'survives-network-failure',
        })

        console.log(`${scenario.name}: FAILED - ${result.error}`)
      } else if (!pluginLoadingOk) {
        // Plugin loading expectation not met
        const expectedText = scenario.expectPluginToLoad ? 'should load' : 'should not load'
        const actualText = result.pluginLoaded ? 'did load' : 'did not load'
        const failureMessage = `Runtime: ${scenario.name} - plugin ${expectedText} but ${actualText}`
        this.fail(check, failureMessage)
        console.log(`${scenario.name}: FAILED - Plugin ${expectedText} but ${actualText}`)
      } else {
        this.fail(check, `Runtime: ${scenario.name} - expected failure but Homebridge started`)
        console.log(`${scenario.name}: FAILED - Expected failure but Homebridge started`)
      }

      return result
    } catch (e) {
      this.couldNotCheck(check, `Runtime: ${scenario.name} - test execution failed - ${this.handleError(e)}`)
      console.log(`${scenario.name}: ERROR - ${this.handleError(e)}`)
      return null
    }
  }

  private async runRealHomebridgeTest(scenario: RuntimeTestScenario): Promise<TestResult> {
    // Many can start in the same millisecond, and each one needs its own port and folder
    const testId = Math.max(Date.now(), this.lastTestId + 1)
    this.lastTestId = testId
    const port = CheckHomebridgePlugin.CONSTANTS.HOMEBRIDGE_PORT_BASE + (testId % 1000)
    const storagePath = join(this.storageRoot, `homebridge-test-${testId}`)

    try {
      // Create storage directory
      await fs.mkdirp(storagePath)

      // Generate Homebridge config
      const config = this.generateHomebridgeConfig(scenario, port)
      await fs.writeJson(join(storagePath, 'config.json'), config, { spaces: 2 })
      await fs.writeFile(join(storagePath, 'http-monitor.js'), this.createHttpMonitoringScript())
      await this.giveToPlugin(storagePath)

      // Run Homebridge test
      const result = await this.startHomebridgeProcess(storagePath, scenario, port)

      // Cleanup
      await this.removeTestArea(storagePath)

      return result
    } catch (e) {
      // Cleanup on error
      if (await fs.pathExists(storagePath)) {
        await this.removeTestArea(storagePath)
      }

      return {
        success: false,
        error: this.handleError(e),
        logs: [],
        duration: 0,
        pluginLoaded: false,
      }
    }
  }

  /**
   * Remove a runtime-test storage directory. A child that outlived the
   * give-up timer in `stopAndThen` can still be writing here during its
   * teardown, so removal is retried, and a directory that still can't be
   * removed is only worth a warning — it must not replace the test result.
   */
  private async removeTestArea(storagePath: string): Promise<void> {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await fs.remove(storagePath)
        return
      } catch (e) {
        if (attempt === 3) {
          console.log(`Warning: could not remove test area ${storagePath} - ${this.handleError(e)}`)
          return
        }
        await new Promise(resolve => setTimeout(resolve, 2000))
      }
    }
  }

  private generateHomebridgeConfig(scenario: RuntimeTestScenario, port: number): HomebridgeConfig {
    const config: HomebridgeConfig = {
      bridge: {
        name: 'Test Bridge',
        // Two bridges with the same one get in each other's way
        username: `CC:22:3D:E3:CE:${(port % 256).toString(16).toUpperCase().padStart(2, '0')}`,
        port,
        pin: '031-45-154',
      },
      accessories: [],
      platforms: [],
    }

    // Add plugin configuration if provided
    if (scenario.config) {
      config.platforms.push(scenario.config)
    }

    return config
  }

  private async startHomebridgeProcess(storagePath: string, scenario: RuntimeTestScenario, port: number): Promise<TestResult> {
    const startTime = Date.now()
    const logs: string[] = []
    const pluginLoadedPatterns = this.buildPluginLoadedPatterns()
    let homebridgeProcess: ChildProcess | null = null

    return new Promise((resolve) => {
      try {
        // Start Homebridge process with HTTP monitoring
        homebridgeProcess = spawn('node', [
          '-r',
          join(storagePath, 'http-monitor.js'),
          'node_modules/.bin/homebridge',
          '-U',
          storagePath,
          ...scenario.debug
            ? ['-D']
            : [],
          ...scenario.readStates
            ? ['-I']
            : [],
        ], {
          ...this.asPlugin({
            HTTP_MONITOR_SCENARIO: scenario.name,
            HTTP_MONITOR_LOG: join(storagePath, 'http-requests.json'),
            HB_STORAGE_PATH: storagePath,
          }),
          stdio: 'pipe',
        })

        let resolved = false
        let success = false
        let errorMessage = ''
        let pluginLoaded = false

        // Stop the child and run `finalize` only once it has exited.
        // Homebridge writes files during its SIGTERM teardown (e.g.
        // accessories/cachedAccessories via the bridge service), and the
        // monitor script flushes its logs at exit — resolving before the
        // process is gone lets the test-area cleanup race those writes
        // (ENOTEMPTY from fs.remove) and read incomplete monitor logs.
        //
        // Waits on 'exit' rather than 'close': 'close' needs the stdio pipes
        // to drain, and a grandchild that inherited them (e.g. a camera
        // plugin's ffmpeg) keeps the pipes open past SIGKILL, which would
        // hang the run. The short delay after 'exit' lets buffered stdio and
        // the monitor's exit-time flush land before logs are read and the
        // test area is removed; the give-up timer bounds pathological cases.
        const stopAndThen = (finalize: () => void): void => {
          const proc = homebridgeProcess
          if (!proc) {
            finalize()
            return
          }
          if (proc.exitCode !== null || proc.signalCode !== null) {
            // Already exited, but buffered stdio may not have drained yet —
            // give it the same grace period as the normal path below
            setTimeout(finalize, 1000)
            return
          }
          let finished = false
          let killTimer: ReturnType<typeof setTimeout>
          let giveUpTimer: ReturnType<typeof setTimeout>
          const finish = (): void => {
            if (finished) {
              return
            }
            finished = true
            clearTimeout(killTimer)
            clearTimeout(giveUpTimer)
            setTimeout(finalize, 1000)
          }
          killTimer = setTimeout(() => proc.kill('SIGKILL'), 10000)
          giveUpTimer = setTimeout(finish, 15000)
          proc.once('exit', finish)
          proc.kill('SIGTERM')
        }

        // Timeout for the entire test
        const testTimeout = setTimeout(() => {
          if (!resolved) {
            resolved = true
            stopAndThen(() => resolve({
              success: false,
              error: 'Test timed out',
              logs,
              duration: Date.now() - startTime,
              httpRequests: [],
              pluginLoaded,
            }))
          }
        }, CheckHomebridgePlugin.CONSTANTS.RUNTIME_TEST_TIMEOUT)

        // Track restart attempts and plugin failures
        let restartCount = 0
        let pluginFailure = false

        // Timeout for Homebridge startup
        const startupTimeout = setTimeout(async () => {
          if (!resolved && success && !pluginFailure) {
            // Homebridge started successfully without plugin failures
            resolved = true
            clearTimeout(testTimeout)
            const states = scenario.readStates
              ? await this.readStates(port)
              : undefined
            stopAndThen(async () => {
              // Read the monitor logs only after the child has exited, so
              // the exit-time flush is included and the files are complete
              const monitored = await this.readMonitorLogs(storagePath)

              resolve({
                ...monitored,
                states,
                success: true,
                error: undefined,
                logs,
                duration: Date.now() - startTime,
                pluginLoaded,
              })
            })
          } else if (!resolved && pluginFailure) {
            // Plugin failure detected
            resolved = true
            clearTimeout(testTimeout)
            // Capture the failure now: the shutdown we're about to trigger
            // logs lines containing 'SIGTERM', which the output handlers
            // store into errorMessage, overwriting the real error.
            const failureError = errorMessage || 'Plugin failure detected'
            stopAndThen(() => resolve({
              success: false,
              error: failureError,
              logs,
              duration: Date.now() - startTime,
              httpRequests: [],
              pluginLoaded,
            }))
          }
        }, CheckHomebridgePlugin.CONSTANTS.HOMEBRIDGE_STARTUP_TIMEOUT)

        // Common function to handle Homebridge supervisor events
        const handleHomebridgeOutput = (output: string) => {
          // Look for successful startup indicators
          if (output.includes('Homebridge is running on port')
            || output.includes('Setup Payload:')
            || output.includes('Scan this code with your HomeKit app')) {
            success = true
          }

          // If using HB Supervisor, wait for full startup
          if (output.includes('[HB Supervisor] Started Homebridge')) {
            success = true
          }

          // Detect plugin loading/initialization. Matches both the plugin's
          // own init log and the core Homebridge "Loaded plugin"/"Registering
          // platform" lines, so detection doesn't depend on plugin wording.
          if (!pluginLoaded && pluginLoadedPatterns.some(re => re.test(output))) {
            pluginLoaded = true
          }

          // Detect Homebridge crashes and restart loops
          if (output.includes('[HB Supervisor] Restarting Homebridge')) {
            restartCount += 1
            pluginFailure = true
            errorMessage = `Homebridge restart loop detected (restart ${restartCount})`
          }

          // Detect Homebridge process ending (indicates a crash when followed by restart)
          if (output.includes('[HB Supervisor] Homebridge process ended')) {
            const codeMatch = output.match(RE_EXIT_CODE)
            if (codeMatch && codeMatch[1] !== '0' && codeMatch[1] !== '143') {
              pluginFailure = true
              errorMessage = `Homebridge crashed with exit code ${codeMatch[1]}`
            }
          }
        }

        // Handle stdout
        homebridgeProcess.stdout?.on('data', (data: Buffer) => {
          const output = data.toString()
          logs.push(`STDOUT: ${output}`)
          handleHomebridgeOutput(output)
        })

        // Handle stderr
        homebridgeProcess.stderr?.on('data', (data: Buffer) => {
          const output = data.toString()
          logs.push(`STDERR: ${output}`)
          handleHomebridgeOutput(output)

          // Look for critical errors that should fail the test
          if (output.includes('TypeError:')
            || output.includes('ReferenceError:')
            || output.includes('Cannot find module')
            || output.includes('SIGKILL')
            || output.includes('SIGTERM')) {
            errorMessage = output.trim()
          }
        })

        // Handle process exit
        homebridgeProcess.on('close', async (code: number) => {
          clearTimeout(testTimeout)
          clearTimeout(startupTimeout)

          if (!resolved) {
            resolved = true

            const { httpRequests, suspiciousFileAccess, diskWrites } = await this.readMonitorLogs(storagePath)

            // Check for any errors in the logs that suggest plugin failure
            const pluginError = this.findErrorLine(logs)

            if ((code === 0 || success) && !pluginFailure && !pluginError) {
              resolve({
                success: true,
                error: undefined,
                logs,
                duration: Date.now() - startTime,
                httpRequests,
                pluginLoaded,
                suspiciousFileAccess,
                diskWrites,
              })
            } else {
              const failureReason = pluginFailure
                ? 'Plugin restart loop detected'
                : pluginError
                  ? `Homebridge stopped after this error: ${pluginError}`
                  : `Homebridge exited with code ${code}`

              resolve({
                success: false,
                error: errorMessage || failureReason,
                logs,
                duration: Date.now() - startTime,
                httpRequests,
                pluginLoaded,
                suspiciousFileAccess,
                diskWrites,
              })
            }
          }
        })

        homebridgeProcess.on('error', (error: Error) => {
          clearTimeout(testTimeout)
          clearTimeout(startupTimeout)

          if (!resolved) {
            resolved = true
            resolve({
              success: false,
              error: error.message,
              logs,
              duration: Date.now() - startTime,
              pluginLoaded: false,
            })
          }
        })
      } catch (e) {
        resolve({
          success: false,
          error: this.handleError(e),
          logs,
          duration: Date.now() - startTime,
          pluginLoaded: false,
        })
      }
    })
  }

  private findErrorLine(logs: string[]): string | undefined {
    return logs
      .flatMap(log => log.split('\n'))
      .find(line => line.includes('Error:') && !line.includes('AssertionError [ERR_ASSERTION]: Cannot generate setupURI'))
      ?.replace(/^STD(?:OUT|ERR): /, '')
      .trim()
      .slice(0, 500)
  }

  private createHttpMonitoringScript(): string {
    return `
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const originalHttpRequest = http.request;
const originalHttpsRequest = https.request;
const originalHttpGet = http.get;
const originalHttpsGet = https.get;
const requests = [];
const logFile = process.env.HTTP_MONITOR_LOG;

function captureRequest(module, originalRequest) {
  return function(...args) {
    let url, options = {};
    
    // Parse arguments (url can be string, URL object, or options object)
    if (typeof args[0] === 'string') {
      url = args[0];
      if (args[1] && typeof args[1] === 'object') {
        options = args[1];
      }
    } else if (args[0] && typeof args[0] === 'object') {
      options = args[0];
      if (options.hostname || options.host) {
        const protocol = module === 'https' ? 'https:' : 'http:';
        const hostname = options.hostname || options.host;
        const port = options.port ? ':' + options.port : '';
        const path = options.path || '/';
        url = protocol + '//' + hostname + port + path;
      } else {
        url = options.href || 'unknown';
      }
    }

    if (url && !url.includes('localhost') && !url.includes('127.0.0.1')) {
      const request = {
        url: url,
        method: options.method || 'GET',
        timestamp: new Date().toISOString(),
        scenario: process.env.HTTP_MONITOR_SCENARIO || 'unknown'
      };
      
      requests.push(request);
      
      // Write to log file immediately
      try {
        fs.writeFileSync(logFile, JSON.stringify(requests, null, 2));
      } catch (e) {
        // Ignore write errors
      }
    }

    return originalRequest.apply(this, args);
  };
}

// Override the HTTP and HTTPS request methods. http.get/https.get call the
// module-internal request function, so overriding .request alone does not
// intercept them - they must be wrapped separately.
http.request = captureRequest('http', originalHttpRequest);
https.request = captureRequest('https', originalHttpsRequest);
http.get = captureRequest('http', originalHttpGet);
https.get = captureRequest('https', originalHttpsGet);

// Also capture using fetch if available (Node 18+)
if (typeof globalThis.fetch === 'function') {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = function(url, options = {}) {
    if (typeof url === 'string' && !url.includes('localhost') && !url.includes('127.0.0.1')) {
      const request = {
        url: url,
        method: options.method || 'GET',
        timestamp: new Date().toISOString(),
        scenario: process.env.HTTP_MONITOR_SCENARIO || 'unknown'
      };
      
      requests.push(request);
      
      try {
        fs.writeFileSync(logFile, JSON.stringify(requests, null, 2));
      } catch (e) {
        // Ignore write errors
      }
    }
    
    return originalFetch.apply(this, arguments);
  };
}

// undici does not use the http and https modules, so it needs its own hook. All other libraries (axios, got,
// node-fetch, request, superagent) do, or use the global fetch. They must stay as they are: a stand-in for one of them
// makes a plugin crash when it uses a part that the stand-in does not have.
const Module = require('module');
const originalRequire = Module.prototype.require;

Module.prototype.require = function(...args) {
  const moduleName = args[0];
  const exportedThing = originalRequire.apply(this, args);
  
  if (moduleName === 'undici') {
    console.log('[HTTP Monitor] Intercepting undici');
    return wrapUndici(exportedThing);
  }
  
  return exportedThing;
};

function wrapUndici(undici) {
  if (!undici || typeof undici !== 'object') return undici;
  
  // Wrap the request method
  if (undici.request) {
    const originalRequest = undici.request;
    undici.request = async function(url, options = {}) {
      const urlStr = typeof url === 'string' ? url : url.toString();
      
      if (!urlStr.includes('localhost') && !urlStr.includes('127.0.0.1')) {
        const requestInfo = {
          url: urlStr,
          method: (options.method || 'GET').toUpperCase(),
          timestamp: new Date().toISOString(),
          scenario: process.env.HTTP_MONITOR_SCENARIO || 'unknown',
          library: 'undici'
        };
        
        requests.push(requestInfo);
        
        try {
          fs.writeFileSync(logFile, JSON.stringify(requests, null, 2));
        } catch (e) {
          // Ignore write errors
        }
      }
      
      return originalRequest.apply(this, arguments);
    };
  }
  
  // Wrap the fetch method if available
  if (undici.fetch) {
    const originalFetch = undici.fetch;
    undici.fetch = function(url, options = {}) {
      const urlStr = typeof url === 'string' ? url : url.toString();
      
      if (!urlStr.includes('localhost') && !urlStr.includes('127.0.0.1')) {
        const requestInfo = {
          url: urlStr,
          method: (options.method || 'GET').toUpperCase(),
          timestamp: new Date().toISOString(),
          scenario: process.env.HTTP_MONITOR_SCENARIO || 'unknown',
          library: 'undici.fetch'
        };
        
        requests.push(requestInfo);
        
        try {
          fs.writeFileSync(logFile, JSON.stringify(requests, null, 2));
        } catch (e) {
          // Ignore write errors
        }
      }
      
      return originalFetch.apply(this, arguments);
    };
  }
  
  // Wrap the Agent class if used
  if (undici.Agent) {
    const OriginalAgent = undici.Agent;
    undici.Agent = class extends OriginalAgent {
      request(...args) {
        const url = args[0];
        const urlStr = typeof url === 'string' ? url : url.toString();
        
        if (!urlStr.includes('localhost') && !urlStr.includes('127.0.0.1')) {
          const requestInfo = {
            url: urlStr,
            method: (args[1]?.method || 'GET').toUpperCase(),
            timestamp: new Date().toISOString(),
            scenario: process.env.HTTP_MONITOR_SCENARIO || 'unknown',
            library: 'undici.Agent'
          };
          
          requests.push(requestInfo);
          
          try {
            fs.writeFileSync(logFile, JSON.stringify(requests, null, 2));
          } catch (e) {
            // Ignore write errors
          }
        }
        
        return super.request(...args);
      }
    };
  }
  
  return undici;
}

// Which addresses could not be reached. All web and MQTT libraries, and fetch, use a socket of Node
const net = require('net');
const connections = [];
const connectionsLog = logFile ? logFile.replace('.json', '-connections.json') : null;
const writeConnections = fs.writeFileSync;
const originalConnect = net.Socket.prototype.connect;

function saveConnections() {
  if (!connectionsLog) return;
  try { writeConnections(connectionsLog, JSON.stringify(connections)); } catch (e) {}
}

net.Socket.prototype.connect = function(...args) {
  try {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const options = first && typeof first === 'object' ? first : { port: first, host: typeof args[1] === 'string' ? args[1] : undefined };
    if (options.port && !options.path && connections.length < 100) {
      const connection = { to: (options.host || 'localhost') + ':' + options.port, connected: false };
      connections.push(connection);
      saveConnections();
      this.once('connect', function () {
        connection.connected = true;
        saveConnections();
      });
    }
  } catch (e) {}
  return originalConnect.apply(this, args);
};

// Note: native ES module import() calls cannot be intercepted from a
// preloaded (-r) CommonJS script. ESM plugins are still monitored via the
// http/https core hooks above, which all HTTP libraries use underneath.

// File system access monitoring
const suspiciousFilePatterns = [
  '.ssh/',
  '.aws/',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'private_key',
  'privatekey',
  '.env',
  '/etc/passwd',
  '/etc/shadow',
  'wallet.dat',
  '.bitcoin',
  '.ethereum',
  'cookies.sqlite',
  'Cookies',
  'Login Data',
  '.bash_history',
  '.zsh_history',
  'known_hosts'
];

const fileAccessLog = process.env.HTTP_MONITOR_LOG ? process.env.HTTP_MONITOR_LOG.replace('.json', '-files.json') : null;
const fileAccesses = [];

// Wrap fs module methods to detect suspicious file access
const originalReadFile = fs.readFile;
const originalReadFileSync = fs.readFileSync;
const originalOpen = fs.open;
const originalOpenSync = fs.openSync;
const originalAccess = fs.access;
const originalAccessSync = fs.accessSync;
const originalStat = fs.stat;
const originalStatSync = fs.statSync;

// The code of a library can have a name such as ec_private_key.js or env-replace.js
function isLibraryCode(file) {
  const full = path.resolve(file);
  return full.includes('/node_modules/') && ['.js', '.cjs', '.mjs'].includes(path.extname(full));
}

function checkSuspiciousPath(path, operation) {
  if (!path || typeof path !== 'string') return;

  const pathStr = path.toString();

  if (isLibraryCode(pathStr)) return;

  for (const pattern of suspiciousFilePatterns) {
    if (pathStr.includes(pattern)) {
      const access = {
        path: pathStr,
        pattern: pattern,
        operation: operation,
        timestamp: new Date().toISOString(),
        scenario: process.env.HTTP_MONITOR_SCENARIO || 'unknown',
        stack: new Error().stack
      };

      fileAccesses.push(access);

      // Write to log file
      if (fileAccessLog) {
        try {
          fs.writeFileSync(fileAccessLog, JSON.stringify(fileAccesses, null, 2));
        } catch (e) {
          // Ignore write errors
        }
      }

      console.log('[File Monitor] Suspicious file access detected:', pathStr);
      break;
    }
  }
}

// Wrap async file operations
fs.readFile = function(path, ...args) {
  checkSuspiciousPath(path, 'readFile');
  return originalReadFile.call(this, path, ...args);
};

fs.readFileSync = function(path, ...args) {
  checkSuspiciousPath(path, 'readFileSync');
  return originalReadFileSync.call(this, path, ...args);
};

fs.open = function(path, ...args) {
  checkSuspiciousPath(path, 'open');
  return originalOpen.call(this, path, ...args);
};

fs.openSync = function(path, ...args) {
  checkSuspiciousPath(path, 'openSync');
  return originalOpenSync.call(this, path, ...args);
};

fs.access = function(path, ...args) {
  checkSuspiciousPath(path, 'access');
  return originalAccess.call(this, path, ...args);
};

fs.accessSync = function(path, ...args) {
  checkSuspiciousPath(path, 'accessSync');
  return originalAccessSync.call(this, path, ...args);
};

fs.stat = function(path, ...args) {
  checkSuspiciousPath(path, 'stat');
  return originalStat.call(this, path, ...args);
};

fs.statSync = function(path, ...args) {
  checkSuspiciousPath(path, 'statSync');
  return originalStatSync.call(this, path, ...args);
};

// Also monitor child_process for suspicious commands
const child_process = require('child_process');
const originalExec = child_process.exec;
const originalExecSync = child_process.execSync;
const originalSpawn = child_process.spawn;

const suspiciousCommands = [
  'cat /etc/passwd',
  'cat ~/.ssh/',
  'find / -name id_rsa',
  'grep -r password',
  'curl.*\\\\|.*sh',
  'wget.*\\\\|.*bash',
  'sudo'
];

child_process.exec = function(command, ...args) {
  if (typeof command === 'string') {
    for (const pattern of suspiciousCommands) {
      if (new RegExp(pattern, 'i').test(command)) {
        const access = {
          command: command,
          operation: 'exec',
          timestamp: new Date().toISOString(),
          scenario: process.env.HTTP_MONITOR_SCENARIO || 'unknown'
        };

        fileAccesses.push(access);

        if (fileAccessLog) {
          try {
            fs.writeFileSync(fileAccessLog, JSON.stringify(fileAccesses, null, 2));
          } catch (e) {
            // Ignore
          }
        }

        console.log('[Command Monitor] Suspicious command detected:', command);
        break;
      }
    }
  }
  return originalExec.call(this, command, ...args);
};

child_process.execSync = function(command, ...args) {
  if (typeof command === 'string') {
    for (const pattern of suspiciousCommands) {
      if (new RegExp(pattern, 'i').test(command)) {
        console.log('[Command Monitor] Suspicious command detected:', command);
        break;
      }
    }
  }
  return originalExecSync.call(this, command, ...args);
};

// Disk write monitoring: flag writes whose resolved path is outside the
// Homebridge storage directory (criteria: plugins should only write there).
const os = require('os');
const origWriteFileSync = fs.writeFileSync;
const writesLog = process.env.HTTP_MONITOR_LOG ? process.env.HTTP_MONITOR_LOG.replace('.json', '-writes.json') : null;
const diskWrites = [];
const allowedRoots = [process.env.HB_STORAGE_PATH || '', os.tmpdir(), '/tmp']
  .filter(Boolean)
  .map(function (p) { try { return path.resolve(p); } catch (e) { return p; } });

// Writes can target an open file descriptor (or a FileHandle) instead of a path.
// Homebridge's own StorageService does this when it saves the accessory cache on
// shutdown. Remember which path each descriptor was opened for, so the write is
// checked against that path instead of the number being read as a relative file
// name (which reported paths like <test-area>/19). Descriptors with no known path,
// such as stdout, are skipped.
const fdPaths = new Map();

function rememberFd(fd, target) {
  try {
    if (typeof fd !== 'number') return;
    const raw = typeof target === 'string' ? target : (target && target.toString ? target.toString() : '');
    if (!raw || raw.indexOf('://') !== -1) {
      fdPaths.delete(fd);
      return;
    }
    fdPaths.set(fd, path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw));
  } catch (e) {}
}

function descriptorOf(target) {
  if (typeof target === 'number') return target;
  if (target && typeof target === 'object' && typeof target.fd === 'number') return target.fd;
  return null;
}

if (typeof fs.openSync === 'function') {
  const origOpenSync = fs.openSync;
  fs.openSync = function (p) {
    const fd = origOpenSync.apply(this, arguments);
    rememberFd(fd, p);
    return fd;
  };
}

if (typeof fs.open === 'function') {
  const origOpen = fs.open;
  fs.open = function (p) {
    const args = Array.prototype.slice.call(arguments);
    const callback = args[args.length - 1];
    if (typeof callback === 'function') {
      args[args.length - 1] = function (err, fd) {
        if (!err) rememberFd(fd, p);
        return callback.apply(this, arguments);
      };
    }
    return origOpen.apply(this, args);
  };
}

['close', 'closeSync'].forEach(function (m) {
  if (typeof fs[m] !== 'function') return;
  const orig = fs[m];
  fs[m] = function (fd) {
    fdPaths.delete(fd);
    return orig.apply(this, arguments);
  };
});

function recordWrite(target, operation) {
  try {
    if (target === undefined || target === null || target === '') return;
    const fd = descriptorOf(target);
    const raw = fd !== null
      ? (fdPaths.get(fd) || '')
      : (typeof target === 'string' ? target : (target && target.toString ? target.toString() : ''));
    if (!raw || raw.indexOf('://') !== -1) return;
    const abs = path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
    for (let i = 0; i < allowedRoots.length; i++) {
      if (abs === allowedRoots[i] || abs.indexOf(allowedRoots[i] + path.sep) === 0) return;
    }
    diskWrites.push({
      path: abs,
      operation: operation,
      timestamp: new Date().toISOString(),
      scenario: process.env.HTTP_MONITOR_SCENARIO || 'unknown'
    });
    if (writesLog) {
      try { origWriteFileSync(writesLog, JSON.stringify(diskWrites, null, 2)); } catch (e) {}
    }
    console.log('[Disk Monitor] Write outside storage dir:', abs);
  } catch (e) {}
}

['writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'createWriteStream', 'mkdir', 'mkdirSync'].forEach(function (m) {
  if (typeof fs[m] !== 'function') return;
  const orig = fs[m];
  fs[m] = function (p) {
    recordWrite(p, m);
    return orig.apply(this, arguments);
  };
});

try {
  const fsp = require('fs/promises');
  if (typeof fsp.open === 'function') {
    const origOpenP = fsp.open;
    fsp.open = function (p) {
      return origOpenP.apply(this, arguments).then(function (handle) {
        rememberFd(handle && handle.fd, p);
        return handle;
      });
    };
  }
  ['writeFile', 'appendFile', 'mkdir'].forEach(function (m) {
    if (typeof fsp[m] !== 'function') return;
    const origp = fsp[m];
    fsp[m] = function (p) {
      recordWrite(p, 'promises.' + m);
      return origp.apply(this, arguments);
    };
  });
} catch (e) {}
`
  }

  private displayHttpRequestSummary(): void {
    if (this.allHttpRequests.length === 0) {
      console.log('\n🌐 HTTP Requests: No external HTTP requests detected')
      return
    }

    console.log('\n🌐 HTTP Requests Summary:')
    console.log('='.repeat(50))

    // Group by URL
    const urlCounts: { [url: string]: { count: number, methods: Set<string>, scenarios: Set<string> } } = {}

    for (const req of this.allHttpRequests) {
      if (!urlCounts[req.url]) {
        urlCounts[req.url] = {
          count: 0,
          methods: new Set(),
          scenarios: new Set(),
        }
      }
      urlCounts[req.url].count += 1
      urlCounts[req.url].methods.add(req.method)
      urlCounts[req.url].scenarios.add(req.scenario)
    }

    // Display each unique URL
    Object.entries(urlCounts)
      .sort(([a], [b]) => a.localeCompare(b))
      .forEach(([url, info]) => {
        const methods = [...info.methods].join(', ')
        const scenarios = [...info.scenarios].join(', ')
        console.log(`📡 ${url}`)
        console.log(`   Methods: ${methods} | Count: ${info.count} | Scenarios: ${scenarios}`)
      })

    console.log(`\n📊 Total: ${this.allHttpRequests.length} requests to ${Object.keys(urlCounts).length} unique URLs`)
  }

  private handleError(e: unknown): string {
    if (e instanceof Error) {
      return e.message
    }
    return String(e)
  }
}

// Only run when started directly (`tsx index.ts`), so the tests can import the class
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const checkHomebridgePlugin = new CheckHomebridgePlugin()
  void checkHomebridgePlugin.start()
}
