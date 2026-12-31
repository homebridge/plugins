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

  it('says which setting and which value stopped Homebridge', () => {
    const text = describeRuntimeFailure({
      message: 'Runtime: Homebridge stops when a setting is wrong - RangeError: no',
      config: { platform: 'Example', port: 8080 },
      wrongSettings: [
        {
          settings: [
            { setting: 'mqtt.port', value: 99999, why: 'The highest port is 65535.' },
          ],
          error: 'RangeError: no\n    at Socket.connect',
        },
        {
          settings: [
            { setting: 'mqtt.`host`', value: '192.168.1.100:99999', why: 'The port in it is too high.' },
          ],
          error: 'TypeError: no',
        },
      ],
    })

    expect(text).toContain('one at a time')
    expect(text).toContain('    - When `mqtt.port` is `99999`. The highest port is 65535.\n\n      ```\n      RangeError: no\n          at Socket.connect\n      ```')
    // The name of a setting cannot end the code around it
    expect(text).toContain('    - When `mqtt.\'host\'` is `192.168.1.100:99999`. The port in it is too high.\n\n      ```\n      TypeError: no')
    expect(text).toContain('"port": 8080')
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
