export const STATISTICS = 'download-statistics.json'
const NEW_STATISTICS = 'download-statistics-new.json'

interface Asset {
  name: string
}

export function isStatistics(asset: Asset): boolean {
  return [STATISTICS, NEW_STATISTICS].includes(asset.name)
}

/** The statistics of a release. Under the other name when the job stopped before it could rename them. */
export function findStatistics<T extends Asset>(assets: T[]): T | undefined {
  return assets.find(x => x.name === STATISTICS) ?? assets.find(x => x.name === NEW_STATISTICS)
}

/**
 * Puts new statistics in a release. GitHub cannot replace a file, and these counts are nowhere else, so the old file only
 * goes away when the new one is there.
 */
export async function replaceStatistics<T extends Asset>(assets: T[], { upload, rename, remove }: {
  upload: (name: string) => Promise<T>
  rename: (asset: T, name: string) => Promise<unknown>
  remove: (asset: T) => Promise<unknown>
}): Promise<void> {
  let old = assets.find(x => x.name === STATISTICS)
  const left = assets.find(x => x.name === NEW_STATISTICS)
  if (left && old) {
    await remove(left)
  } else if (left) {
    await rename(left, STATISTICS)
    old = left
  }

  if (!old) {
    await upload(STATISTICS)
    return
  }
  const added = await upload(NEW_STATISTICS)
  await remove(old)
  await rename(added, STATISTICS)
}
