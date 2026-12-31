/* eslint-disable no-template-curly-in-string */
import { describe, expect, it } from 'vitest'

import { findChangingIds } from './accessory-ids.ts'

/** The code in each ID that was found. */
const found = (code: string) => findChangingIds(code).map(x => x.code)

describe('findChangingIds', () => {
  it.each([
    'api.hap.uuid.generate(config.name)',
    'this.api.hap.uuid.generate(`${PLUGIN_NAME}:${device.name}`)',
    'UUIDGen.generate(\'lamp-\' + this.config.ipAddress)',
    'uuid.generate(name.trim().toLowerCase())',
    'uuid.generate(this.config.host || \'default\')',
    'uuid.generate(createHash(\'md5\').update(lamp.displayName).digest(\'hex\'))',
    'matter?.uuid.generate(sensor.label)',
  ])('finds an ID that can change: %s', (code) => {
    expect(found(`function add(config, device, name, lamp, sensor) { return ${code} }`)).toEqual([code])
  })

  it('says in which line it is, also when the text is made before it', () => {
    expect(findChangingIds(`
      function add(device) {
        const seed = \`lamp:\${device.host}\`
        const text = seed
        return uuid.generate(text)
      }
    `)).toEqual([
      { line: 5, code: 'uuid.generate(text)' },
    ])
  })

  it.each([
    // Something that stays the same
    'uuid.generate(device.id)',
    'uuid.generate(device.serialNumber)',
    'uuid.generate(device.macAddress + device.name)',
    'uuid.generate(deviceId + name)',
    'uuid.generate(device.info.serial.value + device.name)',
    'uuid.generate(normalizeMac(device.mac) || device.ip)',
    'uuid.generate(getSerial(device) + device.name)',
    // The plugin itself chose the text
    'uuid.generate(PLUGIN_NAME)',
    'uuid.generate(settings_1.PLATFORM_NAME)',
    'uuid.generate("the name")',
    'uuid.generate(def.name)',
    'uuid.generate(name.length)',
    // It only looks for an accessory
    'accessory.UUID === uuid.generate(name)',
    'uuid.generate(legacyKey(name))',
    // Not the ID of an accessory
    'password.generate(name)',
  ].map(x => [x]))('is quiet about %s', (code) => {
    expect(found(`function add(device, accessory, deviceId, name, def) { return ${code} }`)).toEqual([])
  })

  it('is quiet about the ID of an older version', () => {
    expect(found('const oldUuid = uuid.generate(device.name)')).toEqual([])
    expect(found('function legacyUuid(name) { return uuid.generate(name) }')).toEqual([])
    expect(found('// The ID that versions up to 1.2.0 made\nconst id = uuid.generate(device.name)')).toEqual([])
    expect(found('// A new accessory\nconst id = uuid.generate(device.name)')).toHaveLength(1)
  })

  it('knows that a Bluetooth address never changes', () => {
    const code = 'uuid.generate(lamp.address)'
    expect(found(`const noble = require('@abandonware/noble')\n${code}`)).toEqual([])
    expect(found(code)).toEqual([code])
    // The name can still change
    expect(found('const noble = require(\'@abandonware/noble\')\nuuid.generate(lamp.name)')).toHaveLength(1)
  })

  it('does not look at the variable of another function', () => {
    expect(found(`
      function one() { const text = device.name }
      function two(text) { return uuid.generate(text) }
    `)).toEqual([])
  })

  it('reads both kinds of modules, and says nothing about code that it cannot read', () => {
    expect(found('import x from \'y\'\nuuid.generate(x.name)')).toHaveLength(1)
    expect(found('#!/usr/bin/env node\nwith (x) { uuid.generate(x.name) }')).toHaveLength(1)
    expect(found('uuid.generate(x.name) }}}')).toEqual([])
  })

  it('does not read code that is packed into one line, or very large', () => {
    const code = 'uuid.generate(x.name)\n'
    expect(found(code)).toHaveLength(1)
    expect(found(`${code}${'a;'.repeat(6000)}`)).toEqual([])
    expect(found(`${code}${'a;\n'.repeat(350_000)}`)).toEqual([])
  })

  it('stops when the time is over', () => {
    const code = 'function add(x) { const y = x.name; return uuid.generate(y) }\n'.repeat(15_000)
    const start = Date.now()
    findChangingIds(code, start + 200)
    expect(Date.now() - start).toBeLessThan(5000)
    expect(findChangingIds(code, start - 1)).toEqual([])
  })
})
