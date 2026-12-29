import { describe, expect, it } from 'vitest'

import { choosePlugins } from './plugin-list.js'

describe('choosePlugins', () => {
  const program = {
    'homebridge-certified': { certified: '2026-12-28' },
    'homebridge-verified': { verified: true },
    // Only asked for it
    'homebridge-new': {},
  }

  it('takes plugins that were certified or verified, and the others once each', () => {
    expect(choosePlugins(program, ['homebridge', 'homebridge-verified'], [])).toEqual([
      'homebridge-certified',
      'homebridge-verified',
      'homebridge',
    ])
  })

  it('leaves out plugins on hold and excluded ones', () => {
    const held = {
      ...program,
      'homebridge-certified': {
        certified: '2026-12-28',
        hold: { reason: 'Wait' },
      },
    }
    expect(choosePlugins(held, ['homebridge'], ['homebridge-verified'])).toEqual(['homebridge'])
  })
})
