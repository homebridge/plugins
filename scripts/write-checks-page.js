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
const DOCS = 'https://developers.homebridge.io/#/certification'
// A full address, as the developer docs show this page too
const SHIELD = '<img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt="">'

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

/** What never stops a plugin: the questions (`hint`), or the tips (`tip`). */
function describeOthers(level) {
  return Object.entries(CHECKS)
    .filter(([, x]) => x.level === level)
    .map(([id, { title, more }]) => `- **${title}**<br>\`${id}\`: ${more}`)
    .join('\n')
}

export function makeChecksPage() {
  const list = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/plugin-checks/check-list.json'), 'utf8'))
  const parts = list.map(({ id, title, checks }, i) => {
    const lines = checks.filter(x => CHECKS[x]).map(describeCheck)
    return `<a id="${id}"></a>\n\n## ${i + 1}. ${title}\n\n${lines.join('\n')
      || `- ${SHIELD} **We found no serious problem in its code**<br>A script cannot do this one. See [a friendly look at your code](${DOCS}/get-certified#a-friendly-look-at-your-code), and [common mistakes](${DOCS}/common-mistakes).`}`
  })
  return `<!-- Made by scripts/write-checks-page.js. Do not change it by hand. -->

# Automatic Checks

A plugin needs all of these points to be **Certified by Homebridge**. A script checks them, and we read the code for the last one. See [Get Certified](${DOCS}/get-certified) for how it works, and the [program updates](https://github.com/homebridge/plugins/wiki/Certified-Program-Updates) for what is new.

The name under each check, such as \`installs\`, is the one that our files and workflows use.

${parts.join('\n\n')}

## Plugins that our computer cannot start

Some plugins need Bluetooth or macOS, for example. The computer that does these checks does not have that, so it cannot start them. This is not a problem with the plugin, and it can still be certified. We look at this part when we read the code. In our files, this is \`runs-here\`.

## Questions about the code

The script also asks a question when it sees something in the code that is often a mistake. It can be wrong, so please look at it. A question never stops a plugin and does not change its shield. We also look at it when we read the code.

${describeOthers('hint')}

## Tips

The script also gives a tip about these. They are good for your users, but you do not have to do them. A tip never stops a plugin and does not change its shield.

${describeOthers('tip')}
`
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  fs.writeFileSync(path.join(ROOT, 'CHECKS.md'), makeChecksPage())
}
