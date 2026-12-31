import { describe, expect, it } from 'vitest'

import { accepts, findMistakes, makeMistakes } from './wrong-settings.ts'

/** The mistakes for one setting, as `setting = value`. */
function mistakes(name: string, value: unknown, limits: object = {}): string[] {
  const schema = {
    properties: {
      [name]: {
        type: typeof value === 'number'
          ? 'integer'
          : 'string',
        ...limits,
      },
    },
  }
  const { alone, texts } = findMistakes({ platform: 'Example', [name]: value }, schema)
  return [
    ...alone,
    ...texts,
  ].map(x => `${x.setting} = ${x.value}`)
}

describe('findMistakes', () => {
  it.each([
    [
      'host',
      '192.168.1.5',
      ['not an address %%', '192.168.1.100:99999'],
    ],
    // Without a value, the plugin would never use it
    [
      'mqttHost',
      '',
      ['not an address %%', '192.168.1.100:99999'],
    ],
    [
      'deviceIP',
      '',
      ['not an address %%', '192.168.1.100:99999'],
    ],
    [
      'server',
      'mqtt.local',
      ['not an address %%', '192.168.1.100:99999'],
    ],
    [
      'broker',
      'mqtt://192.168.1.5:1883',
      ['not an address %%', 'mqtt://192.168.1.5:99999'],
    ],
    [
      'anything',
      'http://me:mine@example.com/a?b=c',
      ['not an address %%', 'http://me:mine@example.com:99999/a?b=c'],
    ],
    [
      'feedUrl',
      '',
      ['not an address %%', 'http://192.168.1.100:99999'],
    ],
    [
      'port',
      8080,
      ['99999'],
    ],
    [
      'mqttport',
      1883,
      ['99999'],
    ],
    [
      'HTTP_PORT',
      1883,
      ['99999'],
    ],
    [
      'port',
      '8080',
      ['99999'],
    ],
    [
      'serialPort',
      '/dev/ttyUSB0',
      ['/dev/ttyUSB0/'],
    ],
    [
      'ffmpegPath',
      'ffmpeg',
      ['/usr/bin/ffmpeg/', 'ffmpeg/'],
    ],
    [
      'ffmpegPath',
      'test-value',
      ['/usr/bin/test-value/'],
    ],
    [
      'tool',
      '/opt/bin/tool',
      ['/opt/bin/tool/'],
    ],
    [
      'topic',
      'test-value',
      ['not an address %%'],
    ],
    // Nobody types a port after these
    ['macAddress', 'AA:BB:CC:DD:EE:FF', []],
    [
      'macAddress',
      'test-value',
      ['not an address %%'],
    ],
    ['emailAddress', 'test@example.com', []],
    ['transport', 'tcp', []],
    ['report', 5, []],
    ['storageFolder', '/var/lib/', []],
    ['profile', 'main', []],
    ['jsonPath', 'data.value', []],
    ['count', 5, []],
    ['name', 'test-value', []],
    ['password', 'FakeSecretpassword', []],
  ])('knows the mistakes for %s with the value %s', (name, value, expected) => {
    expect(mistakes(name, value)).toEqual(expected.map(x => `${name} = ${x}`))
  })

  it('leaves out what the settings screen refuses, also in nested settings and lists', () => {
    const port = { type: 'integer', maximum: 65535 }
    const schema = {
      properties: {
        web: {
          type: 'object',
          properties: { port },
        },
        lamps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              port,
              host: { type: 'string', format: 'ipv4' },
            },
          },
        },
        gates: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              port: { type: 'integer' },
            },
          },
        },
      },
    }
    const config = {
      web: { port: 80 },
      lamps: [
        { port: 80, host: '192.168.1.5' },
      ],
      gates: [
        { port: 80 },
        { port: 81 },
      ],
      byHand: { port: 80 },
    }

    expect(findMistakes(config, schema).alone).toMatchObject([
      { setting: 'gates[0].port', value: 99999 },
    ])
  })
})

describe('accepts', () => {
  it.each([
    [
      { type: 'integer' },
      99999,
      true,
    ],
    [
      { type: 'integer', minimum: 1 },
      99999,
      true,
    ],
    [
      { type: 'integer', maximum: 65535 },
      99999,
      false,
    ],
    [
      { type: 'integer', exclusiveMaximum: 65536 },
      99999,
      false,
    ],
    // A mistake of many plugins, and it says nothing about the value
    [
      { type: 'integer', required: true },
      99999,
      true,
    ],
    [
      { type: 'string' },
      '192.168.1.5:99999',
      true,
    ],
    [
      { type: 'string', format: 'ipv4' },
      '192.168.1.5:99999',
      false,
    ],
    [
      { type: 'string', format: 'hostname' },
      '192.168.1.5:99999',
      false,
    ],
    [
      { type: 'string', format: 'uri' },
      'http://192.168.1.5:99999',
      true,
    ],
    [
      { type: 'string', format: 'uri' },
      'not an address %%',
      false,
    ],
    [
      { type: 'string', format: 'something-else' },
      'not an address %%',
      true,
    ],
    [
      { type: 'string', pattern: '^[\\w-\\.]+$' },
      'not an address %%',
      false,
    ],
    [
      { type: 'string', pattern: '^[\\w-\\.:]+$' },
      '192.168.1.5:99999',
      true,
    ],
    [
      { type: 'string', maxLength: 5 },
      'not an address %%',
      false,
    ],
    [
      {
        type: 'string',
        enum: ['a', 'b'],
      },
      'not an address %%',
      false,
    ],
    [
      {
        type: 'string',
        oneOf: [
          {
            title: 'A',
            enum: ['a'],
          },
          {
            title: 'B',
            enum: ['b'],
          },
        ],
      },
      'c',
      false,
    ],
    // Not on the screen, or with limits that cannot be read
    [undefined, 99999, false],
    [
      { type: 'string', pattern: '(' },
      'a',
      false,
    ],
  ])('knows if the settings screen with %j lets people save %s', (schema, value, expected) => {
    expect(accepts(schema, value)).toBe(expected)
  })
})

describe('makeMistakes', () => {
  it('changes only the wrong setting, and moves the ports that are right', () => {
    const config = {
      host: 'a',
      web: { port: 80 },
      list: [
        { port: 90 },
      ],
    }
    const ports = [
      ['web', 'port'],
      ['list', 0, 'port'],
    ]
    const mistake = {
      setting: 'web.port',
      value: 99999,
      why: '',
      path: ['web', 'port'],
    }

    expect(makeMistakes(config, [mistake], ports, 20)).toEqual({
      host: 'a',
      web: { port: 99999 },
      list: [
        { port: 110 },
      ],
    })
    expect(config.web.port).toBe(80)
  })
})
