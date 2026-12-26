import { describe, expect, it } from 'vitest'

import { selectBundleToRemove } from './retention.js'

let id = 0

function bundle(plugin: string, version: string, day: number) {
  return ['tar.gz', 'sha256'].map(type => ({
    id: id += 1,
    name: `${plugin.replace('/', '@')}-${version}.${type}`,
    label: `${plugin}@${version}.${type}`,
    created_at: `2026-01-${String(day).padStart(2, '0')}T00:00:00Z`,
  }))
}

describe('selectBundleToRemove', () => {
  it('removes both files of the oldest replaced version', () => {
    const oldest = bundle('homebridge-b', '1.0.0', 2)
    const assets = [
      ...bundle('homebridge-a', '1.0.0', 3),
      ...bundle('homebridge-a', '1.1.0', 9),
      ...bundle('homebridge-b', '1.1.0', 8),
      ...oldest,
    ]
    expect(selectBundleToRemove(assets)).toEqual(oldest)
  })

  it('never removes the only version of a plugin, however old it is', () => {
    const replaced = bundle('homebridge-b', '1.0.0', 5)
    const assets = [
      ...bundle('homebridge-a', '1.0.0', 1),
      ...replaced,
      ...bundle('homebridge-b', '1.1.0', 6),
    ]
    expect(selectBundleToRemove(assets)).toEqual(replaced)
    expect(selectBundleToRemove(assets.filter(x => !replaced.includes(x)))).toEqual([])
  })

  it('goes by upload date, not version number', () => {
    const replaced = bundle('homebridge-a', '2.0.0', 1)
    expect(selectBundleToRemove([
      ...replaced,
      ...bundle('homebridge-a', '1.9.0', 2),
    ])).toEqual(replaced)
  })

  it('handles scoped plugins and ignores files which are not bundles', () => {
    const replaced = bundle('@scope/homebridge-a', '1.0.0-beta.1', 3)
    const other = { id: 0, created_at: '2025-01-01T00:00:00Z' }
    expect(selectBundleToRemove([
      { ...other, name: 'download-statistics.json', label: 'download-statistics.json' },
      { ...other, name: 'notes.txt', label: null },
      ...replaced,
      ...bundle('@scope/homebridge-a', '1.0.0', 4),
    ])).toEqual(replaced)
  })
})
