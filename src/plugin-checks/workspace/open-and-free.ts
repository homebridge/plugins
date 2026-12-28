/**
 * What the published files say about two things that a script cannot be sure of. So a person looks at what is found here:
 *
 * - can everyone read all the code?
 * - is every function of the plugin free?
 */

import { basename } from 'node:path'

const PROGRAM_FILE = /\.(?:node|exe|dll|so(?:\.\d+)*|dylib|wasm|jar|pyc|jsc)$/i
// The first bytes of a program, as it often has no file extension: Linux, Windows, macOS (three kinds) and WebAssembly
const PROGRAM_STARTS = [
  '7f454c46',
  '4d5a',
  'cffaedfe',
  'cafebabe',
  'feedfacf',
  '0061736d',
].map(x => new Uint8Array(x.match(/../g)!.map(y => Number.parseInt(y, 16))))
// The names that tools give to variables to hide what code does. Code that was only made smaller has short names
const SCRAMBLED_NAME = /\b_0x[a-f\d]{4,}\b/g
const MANY_SCRAMBLED_NAMES = 20

const TEXT_FILE = /^(?:readme\b.*|package\.json|config\.schema\.json)$|\.(?:[cm]?[jt]s|html)$/i
const PAYMENT: Record<string, RegExp> = {
  'a licence key': /\b(?:licen[cs]e[ _-]?(?:key|code)s?|activation[ _-]codes?)\b/i,
  'a trial': /\b(?:free|days?|months?)[ -]trials?\b|\btrial[ -]licen[cs]e\b/i,
  'a paid version': /(?<!\bno )(?<!\bwithout an? )\b(?:paid|premium|pro)[ -](?:version|(?:plan|tier|licen[cs]e|feature|edition|subscription)s?)\b|\bpaywall/i,
  'a payment service': /\b(?:js|api|checkout|buy|billing)\.stripe\.com\b|\bgumroad\.com\b|\blemonsqueezy\b|\bpaddle\.(?:com|net)\b|\bkeygen\.sh\b|\bpolar\.sh\b/i,
}

function isOwnFolder(from: string): boolean {
  return /^file:(?!\/)/.test(from) && !from.slice(5).split('/').includes('..')
}

/** Is it a ready-made program, and not code that someone can read? */
export function isProgram(file: string, content: Uint8Array): boolean {
  return PROGRAM_FILE.test(file) || PROGRAM_STARTS.some(start => start.every((byte, i) => content[i] === byte))
}

export function isScrambled(text: string): boolean {
  return new Set(text.match(SCRAMBLED_NAME)).size >= MANY_SCRAMBLED_NAMES
}

/** The kinds of payment that a file speaks about. */
export function findPayment(file: string, text: string): string[] {
  return TEXT_FILE.test(basename(file))
    ? Object.keys(PAYMENT).filter(kind => PAYMENT[kind].test(text))
    : []
}

/**
 * The packages that come from somewhere else than npm, such as from a link to a website or to a git repository. A folder
 * in the plugin itself is fine, as that is on npm too.
 */
export function notFromNpm(dependencies: Record<string, unknown>): string[] {
  return Object.entries(dependencies)
    .filter(([, from]) => typeof from !== 'string' || (!isOwnFolder(from) && /[:/]/.test(from.replace(/^npm:(?:@[\w.~-]+\/)?/, ''))))
    .map(([name]) => name)
}
