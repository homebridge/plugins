import fs from 'node:fs'
import path from 'node:path'

import { expect, it } from 'vitest'

const read = name => fs.readFileSync(path.join(import.meta.dirname, '../.github/workflows', name), 'utf8')

it('does not cancel the approval of an icon when another issue gets a label', () => {
  // GitHub cancels a waiting run when a newer one comes into the same group
  const [, group] = read('icon-approved.yml').match(/^concurrency:\n {2}group: (.+)$/m)
  expect(group).toContain('github.event.issue.number')
  expect(group).toContain('github.event.label.name')
})

it('gives the workflow for developers no more than read rights, and always checks their own package', () => {
  const workflow = read('check-plugin.yml')
  expect(workflow.match(/^ *permissions:\n(?: .+\n)+/gm)).toEqual(['permissions:\n  contents: read\n'])
  expect(workflow).not.toMatch(/secrets/)
  // Without it, the published version is checked
  // eslint-disable-next-line no-template-curly-in-string
  expect(workflow).toContain('package-path: ${{ steps.pack.outputs.package }}')
})
