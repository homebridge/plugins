import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

import { afterEach, describe, expect, it } from 'vitest'

import { CheckHomebridgePlugin } from './index.ts'
import { withoutReferences } from './references.ts'

describe('withoutReferences', () => {
  it('puts a description in each place that points to it, also from inside another one', () => {
    expect(withoutReferences({
      $defs: {
        'a/b': { type: 'number' },
      },
      definitions: {
        units: {
          type: 'string',
          enum: ['SECONDS'],
        },
        schedule: {
          type: 'object',
          title: 'Schedule',
          properties: {
            units: { $ref: '#/definitions/units' },
          },
        },
      },
      properties: {
        schedule: { $ref: '#/definitions/schedule' },
        reset: { $ref: '#/definitions/schedule', title: 'Reset' },
        list: {
          type: 'array',
          items: { $ref: '#/$defs/a~1b' },
        },
      },
    }).properties).toEqual({
      schedule: {
        type: 'object',
        title: 'Schedule',
        properties: {
          units: {
            type: 'string',
            enum: ['SECONDS'],
          },
        },
      },
      reset: {
        type: 'object',
        title: 'Reset',
        properties: {
          units: {
            type: 'string',
            enum: ['SECONDS'],
          },
        },
      },
      list: {
        type: 'array',
        items: { type: 'number' },
      },
    })
  })

  it('leaves one that points to itself, to nothing or to another file', () => {
    const properties = {
      gone: { $ref: '#/definitions/gone' },
      name: { $ref: '#/definitions/__proto__' },
      file: { $ref: 'other.json#/definitions/a' },
      wrong: { $ref: '#/%' },
    }
    expect(withoutReferences({ definitions: {}, properties }).properties).toEqual(properties)
    expect(withoutReferences({
      definitions: {
        item: {
          type: 'object',
          properties: {
            more: { $ref: '#/definitions/item' },
          },
        },
      },
      properties: {
        item: { $ref: '#/definitions/item' },
      },
    }).properties.item).toEqual({
      type: 'object',
      properties: {
        more: { $ref: '#/definitions/item' },
      },
    })
    expect(withoutReferences(undefined)).toBeUndefined()
  })

  it('stops when the descriptions grow too fast', () => {
    const definitions = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [
      `d${i}`,
      {
        type: 'object',
        properties: {
          a: { $ref: `#/definitions/d${i + 1}` },
          b: { $ref: `#/definitions/d${i + 1}` },
        },
      },
    ]))
    expect(JSON.stringify(withoutReferences({ definitions, properties: {} })).length).toBeLessThan(2_000_000)
  })
})

describe('the test settings', () => {
  const folders: string[] = []

  afterEach(() => folders.splice(0).forEach(x => rmSync(x, { recursive: true, force: true })))

  async function settings(schema: object): Promise<{ full: any, minimal: any }> {
    process.env.HOMEBRIDGE_PLUGIN_NAME = 'homebridge-example'
    const checker: any = new CheckHomebridgePlugin()
    checker.testPath = mkdtempSync(join(tmpdir(), 'references-'))
    folders.push(checker.testPath)
    const folder = join(checker.testPath, 'node_modules', checker.packageName)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'config.schema.json'), JSON.stringify({ pluginAlias: 'Example', pluginType: 'platform', schema }))
    await checker.testConfigSchema()
    return {
      full: checker.generateFullValidConfig(),
      minimal: checker.generateMinimalRequiredConfig(),
    }
  }

  it('have real values where the schema uses `$ref`', async () => {
    // homebridge/plugins#1582 got `"schedule": null`, and crashed on that
    const { full, minimal } = await settings({
      type: 'object',
      definitions: {
        units: {
          type: 'string',
          enum: ['SECONDS', 'HOURS'],
        },
        schedule: {
          type: 'object',
          properties: {
            time: { type: 'integer', minimum: 1 },
            units: { $ref: '#/definitions/units' },
          },
        },
      },
      required: ['units'],
      properties: {
        units: { $ref: '#/definitions/units' },
        accessories: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              schedule: { $ref: '#/definitions/schedule' },
            },
          },
        },
      },
    })

    expect(full).toEqual({
      platform: 'Example',
      units: 'SECONDS',
      accessories: [
        {
          schedule: { time: 1, units: 'SECONDS' },
        },
      ],
    })
    expect(minimal).toEqual({ platform: 'Example', units: 'SECONDS' })
  })

  it('leave out a setting when the schema does not say what it is, and do not use `null`', async () => {
    const { full, minimal } = await settings({
      type: 'object',
      required: ['value'],
      properties: {
        value: { title: 'Value' },
        list: {
          type: 'array',
          items: { title: 'Value' },
        },
        device: {
          type: 'object',
          properties: {
            id: {
              type: ['string', 'number'],
            },
            port: { type: 'integer' },
          },
        },
      },
    })

    expect(full).toStrictEqual({
      platform: 'Example',
      list: [],
      device: { port: 8080 },
    })
    expect(minimal).toStrictEqual({ platform: 'Example' })
  })
})
