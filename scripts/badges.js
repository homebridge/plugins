/**
 * The "Certified by Homebridge" badges for the README of a plugin. shields.io makes the picture, from a small file for
 * each plugin. So a badge changes by itself with the result of the checks, and the author only adds it once.
 */

import fs from 'node:fs'
import path from 'node:path'

import { PLUGIN_NAME } from './request-form.js'

const LINK = 'https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge'
const DATA = 'https://raw.githubusercontent.com/homebridge/plugins/latest/assets/badges'
const PURPLE = '#491F59'
const RED = '#C62828'
const GREY = '#6C757D'

/** What a badge says. `plugin` is what the Homebridge UI gets, so the badge and the shield there always agree. */
export function describeBadge({ check, hold }) {
  const [message, color] = hold
    ? ['on hold', RED]
    : {
        true: ['certified', PURPLE],
        false: ['not certified', RED],
      }[check?.ok] ?? ['not certified yet', GREY]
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

/** Writes the file of each plugin on the list, and removes the files of plugins that are gone. */
export function writeBadges(folder, plugins) {
  const files = new Map(Object.entries(plugins)
    .filter(([name, x]) => (x.check || x.hold || x.reviewed || x.care === 'team') && name !== 'homebridge-config-ui-x' && PLUGIN_NAME.test(name))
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
