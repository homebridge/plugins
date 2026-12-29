import fs from 'node:fs'
import path from 'node:path'

import { expect, it } from 'vitest'

import { makeChecksPage } from './write-checks-page.js'

it('has a page with all checks that is up to date', () => {
  // Does this fail? Run `npm run checks-page`
  expect(fs.readFileSync(path.join(import.meta.dirname, '../CHECKS.md'), 'utf8')).toBe(makeChecksPage())
})
