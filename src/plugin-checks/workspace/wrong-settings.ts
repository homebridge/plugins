/**
 * Mistakes that people make when they fill in the settings screen. Each one is tried without the others, as one mistake
 * can hide another: a plugin that stops at a wrong address never gets to the wrong port.
 */

import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

export const WRONG_ADDRESS = 'not an address %%'
export const WRONG_PORT = 99999

/** What a setting gets in these checks when its name does not say what it needs. */
export const TEST_VALUE = 'test-value'

/** These say what the plugin is, and people do not make a mistake in them that matters. */
const FIXED = ['platform', 'name']

// Such as `port`, `httpPort` and `mqttport`, but not `transport` or `export`
const RE_PORT_NAME = /(?<![Ii]m|[Aa]ir|[Ee]x|[Pp]ass|[Rr]e|[Ss]up|[Tt]rans)port$|(?<![A-Z])P(?:ort|ORT)$/
const RE_ADDRESS_NAME = /(?:host(?:name)?|address|server|broker|url|endpoint)$|^ip$|_ip$/i
const RE_IP_NAME = /[a-z]I[Pp]$/
// An address of another kind, where nobody types a port
const RE_OTHER_ADDRESS_NAME = /mac_?addr|mail|bluetooth|^ble/i
const RE_ADDRESS = /^(?:example\.com|localhost|\d+(?:\.\d+){3}(?::\d+)?|[\w-]+\.(?:local|lan|home)|[a-z][a-z\d+.-]*:\/\/.*)$/i
const RE_WEB_ADDRESS = /^([a-z][a-z\d+.-]*:\/\/)([^/?#]*@)?(\[[^\]]*\]|[^/:?#]*)(?::\d+)?/i
// Not `xpath` or `jsonPath`, which are a place in an answer
const RE_PATH_NAME = /(?:(?<!json)(?<![xj])path|folder|dir|directory|binary|executable)$|(?<!pro)file$/i
const RE_PATH = /^(?:~|\.{1,2})?\/.*[^/]$/

/** One mistake in one setting. */
export interface Mistake {
  // Such as `mqtt.port`, or `lights[0].url` for the first one in a list
  setting: string
  value: string | number
  // What is wrong with it, for the developer
  why: string
  path: Array<string | number>
}

/** The formats that the settings screen refuses a wrong value of. It accepts everything for the other ones. */
const FORMATS: Record<string, RegExp> = {
  'email': /^[^\s@]+@[^\s@]+$/,
  'hostname': /^(?=.{1,253}$)[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?)*$/i,
  'ipv4': /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?!$)|$)){4}$/,
  'ipv6': /^[\d.A-F]*:[\d.:A-F]*$/i,
  'uri': /^[a-z][a-z\d+.-]*:[^\s%]+$/i,
  'url': /^[a-z][a-z\d+.-]*:[^\s%]+$/i,
  'uuid': /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i,
  'date': /^\d{4}-\d\d-\d\d$/,
  'time': /^\d\d:\d\d/,
  'date-time': /^\d{4}-\d\d-\d\dT/i,
}

/**
 * Does the settings screen let people save this value? If it does not, only a change by hand in `config.json` can cause
 * the mistake. The same goes for a setting that is not on the screen, and for limits that cannot be read.
 */
export function accepts(schema: any, value: unknown): boolean {
  if (!schema || typeof schema !== 'object') {
    return false
  }
  // `required` belongs to the object around it. Many plugins have it here as `true`, and that stops Ajv
  const { format, ...limits } = { ...schema, required: [] }
  try {
    const Ajv = require('ajv')
    const ajv = new Ajv({
      strict: false,
      validateSchema: false,
      // The settings screen does not use it either, and some patterns do not work with it
      unicodeRegExp: false,
      logger: false,
    })
    return ajv.validate(limits, value) === true
      && !(typeof value === 'string' && Object.hasOwn(FORMATS, format) && !FORMATS[format].test(value))
  } catch {
    return false
  }
}

/** The same address, with a port that does not exist. */
function withWrongPort(name: string, value: string): string {
  if (RE_WEB_ADDRESS.test(value)) {
    return value.replace(RE_WEB_ADDRESS, (_all, scheme, login = '', host) => `${scheme}${login}${host}:${WRONG_PORT}`)
  }
  return `${/url$/i.test(name)
    ? 'http://'
    : ''}192.168.1.100:${WRONG_PORT}`
}

const PORT_TOO_HIGH = 'The highest port is 65535.'
const NO_ADDRESS = 'This is not an address.'

function wrongValues(name: string, value: unknown): Array<Pick<Mistake, 'value' | 'why'>> {
  if (typeof value === 'number') {
    return RE_PORT_NAME.test(name)
      ? [
          { value: WRONG_PORT, why: PORT_TOO_HIGH },
        ]
      : []
  }
  if (typeof value !== 'string') {
    return []
  }
  // Not a serial port, such as `/dev/ttyUSB0`
  if (RE_PORT_NAME.test(name) && (value === TEST_VALUE || /^\d*$/.test(value))) {
    return [
      {
        value: String(WRONG_PORT),
        why: PORT_TOO_HIGH,
      },
    ]
  }
  const isOther = RE_OTHER_ADDRESS_NAME.test(name) || (value.includes('@') && !value.includes('://'))
  if (RE_ADDRESS.test(value) || (!isOther && (RE_ADDRESS_NAME.test(name) || RE_IP_NAME.test(name)))) {
    return [
      { value: WRONG_ADDRESS, why: NO_ADDRESS },
      {
        value: withWrongPort(name, value),
        why: `The port in it is too high. ${PORT_TOO_HIGH}`,
      },
    ]
  }
  if (RE_PATH.test(value) || (RE_PATH_NAME.test(name) && !value.endsWith('/'))) {
    const paths = value.includes('/')
      ? [`${value}/`]
      : [
          `/usr/bin/${value || TEST_VALUE}/`,
          // Only the name of a program, such as `ffmpeg`. Some plugins check these in another way
          ...(value && value !== TEST_VALUE
            ? [`${value}/`]
            : []),
        ]
    return paths.map(x => ({
      value: x,
      why: 'The path ends in `/`, so it is a folder and not a file.',
    }))
  }
  return []
}

/**
 * All mistakes to try with these settings. `alone` are in settings for an address, a port or a path. `texts` are in all
 * other free texts: most plugins only show those, so they can be tried together. `ports` are the settings that
 * `makeMistakes` can move.
 */
export function findMistakes(config: any, schema: any): { alone: Mistake[], texts: Mistake[], ports: Array<Mistake['path']> } {
  const alone: Mistake[] = []
  const texts: Mistake[] = []
  const ports: Array<Mistake['path']> = []
  const visit = (value: any, limits: any, path: Mistake['path']): void => {
    if (Array.isArray(value)) {
      // All of them have the same settings
      if (value.length) {
        visit(value[0], Array.isArray(limits?.items)
          ? limits.items[0]
          : limits?.items, [...path, 0])
      }
      return
    }
    if (value && typeof value === 'object') {
      for (const [key, x] of Object.entries(value)) {
        if (!FIXED.includes(key)) {
          visit(x, limits?.properties?.[key], [...path, key])
        }
      }
      return
    }
    const name = String(path.findLast(x => typeof x === 'string') ?? '')
    const setting = path.map((x, i) => typeof x === 'number'
      ? `[${x}]`
      : `${i
        ? '.'
        : ''}${x}`).join('')
    if (typeof value === 'number' && RE_PORT_NAME.test(name)) {
      ports.push(path)
    }
    const wrong = wrongValues(name, value)
    alone.push(...wrong.filter(x => accepts(limits, x.value)).map(x => ({ ...x, setting, path })))
    if (!wrong.length && value === TEST_VALUE && accepts(limits, WRONG_ADDRESS)) {
      texts.push({
        setting,
        value: WRONG_ADDRESS,
        why: 'This is a text with spaces and signs.',
        path,
      })
    }
  }
  visit(config, schema, [])
  return { alone, texts, ports }
}

/**
 * The same settings with these mistakes in them. A plugin can have a small web server of its own, so with `move`, the
 * ports without a mistake go up by that number. Then two starts at the same moment do not want the same one.
 */
export function makeMistakes(config: any, mistakes: Mistake[], ports: Array<Mistake['path']> = [], move = 0): any {
  const result = structuredClone(config)
  for (const path of ports) {
    const parent = path.slice(0, -1).reduce((x, key) => x[key], result)
    parent[path.at(-1)!] += move
  }
  for (const { path, value } of mistakes) {
    const parent = path.slice(0, -1).reduce((x, key) => x[key], result)
    parent[path.at(-1)!] = value
  }
  return result
}
