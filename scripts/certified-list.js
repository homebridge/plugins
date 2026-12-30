/**
 * The numbers and the list of certified plugins, for the wiki page "Certified by Homebridge". They are made again with
 * every change of a plugin, so nobody has to change the page.
 */

import fs from 'node:fs'
import path from 'node:path'

/** `plugins` is what the Homebridge UI gets, so the numbers and the shields there always agree. */
export function writeCertifiedList(folder, plugins, program) {
  const all = Object.keys(plugins).filter(x => plugins[x].open)
  const certified = all.filter(x => !plugins[x].open.length).sort()

  fs.writeFileSync(path.join(folder, 'certified-stats.json'), `${JSON.stringify({
    certified: certified.length,
    awaiting: all.length - certified.length,
    total: all.length,
  }, null, 2)}\n`)
  // GitHub shows a CSV file as a table that people can search
  fs.writeFileSync(path.join(folder, 'certified-plugins.csv'), `${[
    [
      'Plugin',
      'Version',
      'First certified',
      'Link',
    ],
    ...certified.map(x => [
      x,
      plugins[x].version ?? '',
      program[x].certified ?? '',
      `https://www.npmjs.com/package/${x}`,
    ]),
  ].map(x => x.join(',')).join('\n')}\n`)
}
