/**
 * The "Certified by Homebridge" badges for the README of a plugin. shields.io makes the picture, from a small file for
 * each plugin. So a badge changes by itself with the result of the checks, and the author only adds it once.
 */

import fs from 'node:fs'
import path from 'node:path'

import { PLUGIN_NAME } from './request-form.js'

const LINK = 'https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge'
const DATA = 'https://raw.githubusercontent.com/homebridge/plugins/latest/assets/badges'
// The colours of the shields in `assets/shields`, which are those of the Homebridge UI
const GREEN = '#4caf50'
const ORANGE = '#e67e00'

/** What a badge says. `plugin` is what the Homebridge UI gets, so the badge and the shield there always agree. */
export function describeBadge({ open }) {
  const [message, color] = open?.length === 0
    ? ['certified plugin', GREEN]
    : ['awaiting certification', ORANGE]
  return {
    schemaVersion: 1,
    label: 'homebridge',
    message,
    color,
  }
}

/** The badge in its three styles, as Markdown. */
export function badgeMarkdown(plugin) {
  const logo = 'logo=homebridge&logoColor=white'
  return [
    `style=flat&${logo}&label=`,
    'style=flat',
    `style=for-the-badge&${logo}`,
  ].map(options => `[![certified-by-homebridge](https://img.shields.io/endpoint?url=${DATA}/${plugin}.json&${options})](${LINK})`)
}

/** Writes the file of each plugin in the program, and removes the files of plugins that are gone. */
export function writeBadges(folder, plugins) {
  const files = new Map(Object.entries(plugins)
    .filter(([name, x]) => x.open && name !== 'homebridge-config-ui-x' && PLUGIN_NAME.test(name))
    .map(([name, x]) => [
      path.join(folder, `${name}.json`),
      `${JSON.stringify(describeBadge(x))}\n`,
    ]))

  fs.mkdirSync(folder, { recursive: true })
  for (const entry of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name)
    if (entry.isFile() && !files.has(file)) {
      fs.rmSync(file)
    }
  }
  for (const [file, text] of files) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
}

const shield = (file, alt, size = 18) => `<img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/${file}.svg" width="${size}" height="${size}" align="top" alt="${alt}">`
/** The shields of the Homebridge UI, for our replies on GitHub. */
export const SHIELDS = {
  certified: shield('certified', 'Certified', 24),
  awaiting: shield('applied', 'Awaiting certification', 24),
  // For a line that is fine or not. The text next to it already says it
  fine: shield('certified', ''),
  open: shield('applied', ''),
}
