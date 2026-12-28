import { Buffer } from 'node:buffer'

import { describe, expect, it } from 'vitest'

import { findPayment, isProgram, isScrambled, notFromNpm } from './open-and-free.js'

describe('code that nobody can read', () => {
  it.each([
    [
      'native/worker',
      Buffer.from('\x7FELF\x02'),
      true,
    ],
    [
      'native/worker',
      Buffer.from('cffaedfe07', 'hex'),
      true,
    ],
    [
      'lib/bluetooth.node',
      Buffer.from(''),
      true,
    ],
    [
      'lib/libcamera.so.1.2',
      Buffer.from(''),
      true,
    ],
    [
      'dist/index.js',
      Buffer.from('export default 1'),
      false,
    ],
    [
      'images/logo.png',
      Buffer.from('\x89PNG', 'latin1'),
      false,
    ],
    [
      'dist/index.node.js',
      Buffer.from('export default 1'),
      false,
    ],
  ])('knows a ready-made program: %s', (file, content, expected) => {
    expect(isProgram(file, content)).toBe(expected)
  })

  it('knows scrambled code, but not code that was only made smaller', () => {
    const scrambled = Array.from({ length: 30 }, (_, i) => `const _0x${(4096 + i).toString(16)}=1`).join(';')
    expect(isScrambled(scrambled)).toBe(true)
    expect(isScrambled('const a=1,b=2;function c(d){return d+a+b}'.repeat(50))).toBe(false)
    // One number that looks like such a name, many times
    expect(isScrambled('_0x1a2b '.repeat(50))).toBe(false)
  })
})

describe('a plugin that is not free', () => {
  it.each([
    [
      'README.md',
      'Enter your license key',
      ['a licence key'],
    ],
    [
      'README.md',
      'Pro: $1.99/mo + 14-Day Free Trial',
      ['a trial'],
    ],
    [
      'config.schema.json',
      '{ "title": "Premium features" }',
      ['a paid version'],
    ],
    [
      'lib/platform.js',
      'fetch("https://api.stripe.com/v1/charges")',
      ['a payment service'],
    ],
    [
      'dist/index.js',
      'log.warn("Pro subscription inactive, start a free trial")',
      ['a trial', 'a paid version'],
    ],
  ])('finds it in %s: %s', (file, text, expected) => {
    expect(findPayment(file, text)).toEqual(expected)
  })

  it.each([
    // What real plugins say
    ['README.md', 'An account is required (no paid subscription is needed)'],
    ['README.md', 'Extend the trial period in the Tuya IoT Platform'],
    ['README.md', 'Released under the MIT license. You can support me on PayPal'],
    ['dist/types.js', 'const { productKey, productCode } = device'],
    ['dist/index.js', 'label: "Lock and unlock codes"'],
    ['dist/platform.js', '// Panels with chipId are Pro versions'],
    ['config.schema.json', '{ "title": "Activation Key Code" }'],
    // Not about the version that is checked
    ['CHANGELOG.md', 'No longer needs a license key'],
    ['lib/translations.json', '{ "Paywall": "Paywall" }'],
  ])('does not report %s: %s', (file, text) => {
    expect(findPayment(file, text)).toEqual([])
  })
})

it('knows which packages do not come from npm', () => {
  expect(notFromNpm({
    'a': '^1.2.3',
    'b': '1.x || >=2.5.0 <3',
    'c': 'latest',
    'd': 'npm:other@^1.0.0',
    'e': 'npm:@scope/other@^1.0.0',
    'own-folder': 'file:./lib/fakegato-history',
    'from-git': 'git+https://gitlab.com/owner/repo.git',
    'from-github': 'owner/repo',
    'from-website': 'https://example.com/package.tgz',
    'from-folder': 'file:../other',
    'from-inside': 'file:./lib/../../other',
    'from-disk': 'file:/opt/other',
    'broken': null,
  })).toEqual([
    'from-git',
    'from-github',
    'from-website',
    'from-folder',
    'from-inside',
    'from-disk',
    'broken',
  ])
})
