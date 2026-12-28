import { describe, expect, it } from 'vitest'

import { describeRuntimeFailure } from './runtime-failure.js'

describe('describeRuntimeFailure', () => {
  it('shows the settings that stopped the plugin', () => {
    const text = describeRuntimeFailure({
      message: 'Runtime: full config - expected startup but failed - TypeError: no',
      config: { platform: 'Example' },
    })

    expect(text).toContain('"platform": "Example"')
    expect(text).toContain('TypeError: no')
  })

  it('says that the settings have mistakes on purpose', () => {
    expect(describeRuntimeFailure({
      message: 'Runtime: wrong settings - expected startup but failed - RangeError: no',
      config: { port: 99999 },
      hasWrongSettings: true,
    })).toContain('mistakes on purpose')
  })

  it('works when the plugin had no settings', () => {
    // homebridge-notify-switch had no result at all, as this stopped with an error
    const text = describeRuntimeFailure({
      message: 'Runtime: no config - expected startup but failed - Error: no',
    })

    expect(text).toContain('has no settings')
    expect(text).toContain('Error: no')
  })
})
