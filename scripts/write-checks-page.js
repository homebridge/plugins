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
const SHIELD = '<img src="assets/shields/certified.svg" width="18" height="18" align="top" alt="">'

function describeCheck(id) {
  const { level, title, more } = CHECKS[id]
  const text = [
    more,
    ...(level === 'person'
      ? ['_If the script finds this, we look at it first._']
      : []),
  ].filter(Boolean).join(' ')
  return `- ${SHIELD} **${title}**<br>\`${id}\`${text && `: ${text}`}`
}

export function makeChecksPage() {
  const list = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/plugin-checks/check-list.json'), 'utf8'))
  const parts = list.map(({ id, title, checks }, i) => {
    const lines = checks.filter(x => CHECKS[x]).map(describeCheck)
    return `<a id="${id}"></a>\n\n## ${i + 1}. ${title}\n\n${lines.join('\n')
      || `- ${SHIELD} **We found no serious problem in its code**<br>See [a friendly look at your code](${WIKI}#a-friendly-look-at-your-code), and [what we find most often](https://developers.homebridge.io/#/api/common-findings).`}`
  })
  return `<!-- Made by scripts/write-checks-page.js. Do not change it by hand. -->

# All checks for certified plugins

This is the technical list, for developers. [Certified by Homebridge](${WIKI}) explains how it works.

A plugin needs all of these to be certified.

The name under each check, such as \`installs\`, is the one that our files and workflows use.

${parts.join('\n\n')}

## Plugins that our computer cannot start

Some plugins need Bluetooth or macOS, for example. The computer that does these checks does not have that, so it cannot start them. This is not a problem with the plugin, and it can still be certified. We look at this part when we read the code. In our files, this is \`runs-here\`.
`
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  fs.writeFileSync(path.join(ROOT, 'CHECKS.md'), makeChecksPage())
}
