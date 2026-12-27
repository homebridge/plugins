import { describe, expect, it } from 'vitest'

import { choosePlugins } from './plugin-list.js'

describe('choosePlugins', () => {
  const checks = {
    'homebridge-a': {
      passed: { version: '1.0.0' },
    },
    'homebridge-new': {
      passed: { version: '1.0.0' },
    },
    'homebridge-never-passed': {},
  }

  it('takes verified plugins and plugins that passed, once each', () => {
    expect(choosePlugins(['homebridge-a', 'homebridge-b'], checks, {}, ['homebridge', 'homebridge-b'], []))
      .toEqual([
        'homebridge-a',
        'homebridge-b',
        'homebridge-new',
        'homebridge',
      ])
  })

  it('leaves out plugins on hold and excluded ones', () => {
    expect(choosePlugins(['homebridge-a', 'homebridge-b'], checks, { 'homebridge-a': {} }, [], ['homebridge-b']))
      .toEqual(['homebridge-new'])
  })
})
