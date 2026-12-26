import { describe, expect, it } from 'vitest'

import { getLetterRelease, LETTER_RELEASES } from './releases.js'

describe('getLetterRelease', () => {
  // Keep these examples the same as the ones for `getPluginReleaseTag` in homebridge-config-ui-x
  it.each([
    ['homebridge-hue', 'bundles-h'],
    ['homebridge-zigbee-nt', 'bundles-z'],
    ['@homebridge-plugins/homebridge-govee', 'bundles-g'],
    ['@scope/example', 'bundles-e'],
    ['homebridge', 'bundles-h'],
    ['homebridge-Example', 'bundles-e'],
    ['homebridge-3em', 'bundles-other'],
    ['homebridge-', 'bundles-other'],
  ])('puts %s in %s', (name, release) => {
    expect(getLetterRelease(name)).toBe(release)
    expect(LETTER_RELEASES).toContain(release)
  })

  it('has one release for each letter, and one for everything else', () => {
    expect(new Set(LETTER_RELEASES).size).toBe(27)
  })
})
