/**
 * Bundles are stored on one release per letter, as GitHub limits how many files a release can hold.
 *
 * The Homebridge UI uses the same rule to find a bundle (`getPluginReleaseTag` in
 * homebridge-config-ui-x), so a change here needs the same change there.
 */
export const LETTER_RELEASES = [
  ...'abcdefghijklmnopqrstuvwxyz',
  'other',
].map(x => `bundles-${x}`)

/**
 * Get the letter release for a plugin: the first letter of its name, without
 * the scope and the `homebridge-` prefix
 */
export function getLetterRelease(pluginName: string): string {
  const letter = pluginName
    .replace(/^@[^/]+\//, '')
    .replace(/^homebridge-/, '')
    .charAt(0)
    .toLowerCase()
  return /^[a-z]$/.test(letter)
    ? `bundles-${letter}`
    : 'bundles-other'
}
