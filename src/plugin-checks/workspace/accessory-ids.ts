/**
 * Is the ID of an accessory made from something that people can change, such as its name or its IP address? Then a small
 * change in the settings makes a new accessory, and the old one loses its room and its automations.
 *
 * This only reads the code, and it can be wrong. So it asks the developer to look, and it never stops a plugin.
 */

import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

// Code that a tool has packed together. A line number would not help there, and reading it could take very long
const MAX_FILE = 1_000_000
const RE_PACKED = /^.{10000}/m

// The last word of a name such as `config.name`, `deviceName`, `ip_address` and `hostIP`
const RE_CHANGES = /^(?:(?:display|device|friendly|room|zone|config|accessory|custom)_?)?(?:name|label|title|ip|host|hostname|address|ipaddress|ip_address|url)$/i
// One of these stays the same, also when there is a name next to it
const RE_STAYS = /serial|mac(?:$|_?addr)|(?:uuid|udid|duid|guid)$|unique|^(?:id|did|pid|sid|sn)$|_id$|identifier/i
const RE_STAYS_CASE = /[a-z\d]I[dD](?![a-z])/
// Fixed in the code: `PLUGIN_NAME`, or a list of the plugin itself such as `for (const def of SENSORS)`
const RE_CONSTANT = /^[A-Z][A-Z\d]*(?:_[A-Z\d]+)*$/
const RE_OWN_LIST = /^(?:def|definition|spec|type|kind|preset|descriptor|template|plugin|pkg|package|packageJson)$/i
// The ID from an older version, to find the accessories that are already there. That is what a plugin should do
const RE_OLD = /legacy|migrat|previous|former|^old|Old(?![a-z])/i
const RE_OLD_COMMENT = /\b(?:legacy|migrat\w*|previous\w*|former\w*|older?|earlier|versions? (?:up to|before)|used to)\b/i
// A Bluetooth device has an address that never changes
const RE_BLUETOOTH = /bluetooth|\bble\b|\bnoble\b/i

export interface ChangingId {
  line: number
  // The code of the ID, such as `uuid.generate(config.name)`
  code: string
}

interface Node {
  type: string
  start: number
  end: number
  [key: string]: any
}

function childrenOf(node: Node): Node[] {
  return Object.values(node).flat().filter(x => typeof x?.type === 'string')
}

function parse(text: string): Node | null {
  const { parse } = require('acorn')
  for (const sourceType of ['module', 'script']) {
    try {
      return parse(text, {
        ecmaVersion: 'latest',
        sourceType,
        locations: true,
        allowReturnOutsideFunction: true,
        allowHashBang: true,
      })
    } catch {
      // Not this kind of file
    }
  }
  return null
}

/** The value that a variable gets, in the function where it is used or one around it. Null when it is an argument. */
function findValue(name: string, scopes: Node[], until: number): Node | null {
  for (const scope of scopes) {
    if (Date.now() > until) {
      return null
    }
    if (scope.params?.some((x: Node) => JSON.stringify(x, [
      'type',
      'name',
      'left',
      'value',
      'properties',
      'elements',
      'argument',
    ]).includes(`"name":"${name}"`))) {
      return null
    }
    // Not in the functions in it, as those have their own variables
    const todo = childrenOf(scope)
    for (let node = todo.shift(); node; node = todo.shift()) {
      if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.id.name === name) {
        return node.init
      }
      if (!node.type.includes('Function')) {
        todo.push(...childrenOf(node))
      }
    }
  }
  return null
}

/** All names that the ID is made from, with the name of the object that each one is in. */
function namesIn(node: Node | null, scopes: Node[], until: number, depth = 3): Array<{ name: string, of?: string }> {
  if (!node) {
    return []
  }
  if (node.type === 'Identifier') {
    const value = depth && !RE_CONSTANT.test(node.name)
      ? findValue(node.name, scopes, until)
      : null
    return value
      ? namesIn(value, scopes, until, depth - 1)
      : [
          { name: node.name },
        ]
  }
  if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
    // `name.trim()` is made from the name, and `this.getSerial()` says what it gives
    return [
      node.callee.object,
      ...node.arguments,
    ].flatMap(x => namesIn(x, scopes, until, depth)).concat({ name: node.callee.property.name ?? '' })
  }
  if (node.type === 'MemberExpression') {
    const { object, property, computed } = node
    const name = computed
      ? property.value
      : property.name
    const of = object.type === 'MemberExpression'
      ? object.property.name
      : object.name
    return [
      ...(typeof name === 'string'
        ? [
            { name, of },
          ]
        : []),
      // `device.info.serial.value` also counts as a serial number, but `name` in `name.length` is not a value of its own
      ...(object.type === 'Identifier' || object.type === 'ThisExpression'
        ? []
        : namesIn(object, scopes, until, depth)),
    ]
  }
  return childrenOf(node).flatMap(x => namesIn(x, scopes, until, depth))
}

/**
 * The places in one file where the ID of an accessory is made from a name or an address, and from nothing that stays. It
 * stops at the time `until`, with what it found so far.
 */
export function findChangingIds(text: string, until = Number.POSITIVE_INFINITY): ChangingId[] {
  if (!/uuid/i.test(text) || !text.includes('generate') || text.length > MAX_FILE || RE_PACKED.test(text)) {
    return []
  }
  const tree = parse(text)
  if (!tree) {
    return []
  }
  const isBluetooth = RE_BLUETOOTH.test(text)
  const lines = text.split('\n')
  const found: ChangingId[] = []

  /** Is it only used to find what an older version made? The names around it say so, or a comment above it. */
  const isOld = (node: Node, around: Node[], names: string[]): boolean => {
    const above = lines.slice(Math.max(node.loc.start.line - 5, 0), node.loc.start.line).filter(x => /^\s*(?:\/\/|\/?\*)|\/\//.test(x))
    return [
      ...names,
      ...around.flatMap(x => [
        x.id?.name,
        x.key?.name,
        x.left?.property?.name ?? x.left?.name,
      ]),
    ].some(x => typeof x === 'string' && RE_OLD.test(x))
    || above.some(x => RE_OLD_COMMENT.test(x.slice(x.search(/\/\/|\*/))))
  }

  const visit = (node: Node, scopes: Node[], around: Node[]): void => {
    if (Date.now() > until) {
      return
    }
    const { callee } = node
    if (node.type === 'CallExpression'
      && callee.type === 'MemberExpression'
      && callee.property.name === 'generate'
      // `accessory.UUID === uuid.generate(name)` only looks for one
      && around[0]?.type !== 'BinaryExpression'
      && /uuid/i.test(text.slice(callee.object.start, callee.object.end))) {
      const names = node.arguments.flatMap((x: Node) => namesIn(x, scopes, until)) as ReturnType<typeof namesIn>
      const changes = names.some(({ name, of }) => RE_CHANGES.test(name)
        && !RE_CONSTANT.test(name)
        && !RE_OWN_LIST.test(of ?? '')
        && !(isBluetooth && /address$/i.test(name)))
      if (changes
        && !names.some(({ name }) => RE_STAYS.test(name) || RE_STAYS_CASE.test(name))
        && !isOld(node, around, names.map(x => x.name))) {
        found.push({
          line: node.loc.start.line,
          code: text.slice(node.start, node.end).replace(/\s+/g, ' '),
        })
      }
    }
    const inner = node.type.includes('Function')
      ? [node, ...scopes]
      : scopes
    childrenOf(node).forEach(x => visit(x, inner, [node, ...around]))
  }
  visit(tree, [tree], [])
  return found
}
