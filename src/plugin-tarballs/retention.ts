/**
 * GitHub refuses new assets on a release which already holds this many
 */
export const RELEASE_ASSET_LIMIT = 1000

/**
 * Slots to leave free on each release, for download-statistics.json and anything added by hand
 */
export const RELEASE_ASSET_HEADROOM = 10

export interface BundleAsset {
  id: number
  name: string
  label: string | null
  created_at: string
}

/**
 * Get the bundles whose version has been replaced by a newer one, oldest first.
 * Each bundle is the list of its assets (tarball and checksum).
 */
function getReplacedBundles<T extends BundleAsset>(assets: T[]): T[][] {
  const plugins = new Map<string, Map<string, T[]>>()

  for (const asset of assets) {
    // Labels look like `homebridge-example@1.2.3.tar.gz`; anything else is not a bundle
    const label = (asset.label ?? '').replace(/\.(?:tar\.gz|sha256)$/, '')
    const separator = label.lastIndexOf('@')
    if (label === asset.label || separator < 1) {
      continue
    }

    const name = label.substring(0, separator)
    const version = label.substring(separator + 1)
    const versions = plugins.get(name) ?? new Map<string, T[]>()
    versions.set(version, [
      ...(versions.get(version) ?? []),
      asset,
    ])
    plugins.set(name, versions)
  }

  const createdAt = (bundle: T[]) => Math.max(...bundle.map(x => new Date(x.created_at).getTime()))

  return [
    ...plugins.values(),
  ]
    .flatMap(versions => [
      ...versions.values(),
    ]
      .sort((a, b) => createdAt(b) - createdAt(a))
      .slice(1))
    .sort((a, b) => createdAt(a) - createdAt(b))
}

/**
 * Choose which bundle to remove when a release is out of room.
 *
 * Only a version which has been replaced by a newer one is ever chosen, oldest first,
 * so the newest bundle of every plugin is always kept. Returns the assets of that
 * version (tarball and checksum), or an empty array if there is nothing to remove.
 */
export function selectBundleToRemove<T extends BundleAsset>(assets: T[]): T[] {
  return getReplacedBundles(assets)[0] ?? []
}

/**
 * Check if a release can take a bundle for a plugin it does not hold yet, once every
 * replaced version has been removed. The headroom is left for updates to the plugins
 * which are already there.
 */
export function hasRoomForNewPlugin(assets: BundleAsset[]): boolean {
  return assets.length - getReplacedBundles(assets).flat().length + 2 <= RELEASE_ASSET_LIMIT - RELEASE_ASSET_HEADROOM
}
