/** What `certified-program.json` says about a plugin, as far as the bundles need it. */
export interface ProgramEntry {
  verified?: boolean
  certified?: string
  hold?: unknown
}

/**
 * The plugins that get a bundle: the ones that were certified once, the verified ones from before that, and a few others.
 * A plugin keeps its bundle when it is not certified for a while, so that installing it does not suddenly change.
 *
 * A plugin on hold gets none. The team stopped it, so nobody should get it from us.
 */
export function choosePlugins(program: Record<string, ProgramEntry>, additional: string[], excluded: string[]): string[] {
  return [
    ...new Set([
      ...Object.keys(program).filter(name => program[name].certified || program[name].verified),
      ...additional,
    ]),
  ].filter(name => !excluded.includes(name) && !(Object.hasOwn(program, name) && program[name].hold))
}
