/**
 * Makes `CHECKS.md`: the technical list with every check, in the same lines as users see. Run it after a change of
 * `src/plugin-checks/levels.ts` or `src/plugin-checks/check-list.json`:
 *
 *   npm run checks-page
 */

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import { CHECKS } from '../src/plugin-checks/levels.ts'

const ROOT = path.join(import.meta.dirname, '..')
const WIKI = 'https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge'
const shield = (file, alt) => `<img src="assets/shields/${file}.svg" width="18" height="18" align="top" alt="${alt}">`
const SHIELDS = {
  must: shield('problem-found', 'red'),
  warning: shield('warning', 'orange'),
  person: shield('not-checked', 'grey'),
}

function describeCheck(id) {
  const { level, title, more, newMustFix } = CHECKS[id]
  const text = `- ${SHIELDS[level]} **${title}**${newMustFix ? ' ✱' : ''}<br>\`${id}\``
  return more
    ? `${text}: ${more}`
    : text
}

export function makeChecksPage() {
  const list = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/plugin-checks/check-list.json'), 'utf8'))
  const order = Object.keys(SHIELDS)
  const parts = list.map(({ id, title, checks }, i) => {
    const lines = checks
      .filter(x => CHECKS[x])
      .toSorted((a, b) => order.indexOf(CHECKS[a].level) - order.indexOf(CHECKS[b].level))
      .map(describeCheck)
    return `<a id="${id}"></a>\n\n## ${i + 1}. ${title}\n\n${lines.join('\n')
      || `- ${SHIELDS.must} **We found no serious problem in its code**<br>We read the code of each new version. See [a friendly look at your code](${WIKI}#a-friendly-look-at-your-code).`}`
  })
  return `<!-- Made by scripts/write-checks-page.js. Do not change it by hand. -->

# All checks for certified plugins

This is the technical list, for developers. [Certified by Homebridge](${WIKI}) explains how it works.

The shield shows what happens when a plugin does not pass a check:

- ${SHIELDS.must} **Red:** the plugin is not certified until this is fixed.
- ${SHIELDS.warning} **Orange:** the plugin can be certified, but users see a warning. With a ✱, a **new** plugin has to fix it first.
- ${SHIELDS.person} **Grey:** this is not always wrong, so someone from the Homebridge team looks at it once.

The name under each check, such as \`installs\`, is the one that our files and workflows use.

${parts.join('\n\n')}
`
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  fs.writeFileSync(path.join(ROOT, 'CHECKS.md'), makeChecksPage())
}
