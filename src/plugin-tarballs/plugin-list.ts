/**
 * The plugins that get a bundle: the verified ones, the ones with a version that passed the checks, and a few others.
 *
 * A plugin on hold gets none. The team stopped it, so nobody should get it from us.
 */
export function choosePlugins(
  verified: string[],
  checks: Record<string, { passed?: unknown }>,
  holds: Record<string, unknown>,
  additional: string[],
  excluded: string[],
): string[] {
  return [
    ...new Set([
      ...verified,
      ...Object.keys(checks).filter(name => checks[name]?.passed),
      ...additional,
    ]),
  ].filter(name => !excluded.includes(name) && !Object.hasOwn(holds, name))
}
