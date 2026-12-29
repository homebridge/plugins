import { describe, expect, it } from 'vitest'

import { findStatistics, replaceStatistics, STATISTICS } from './statistics.js'

interface File {
  name: string
  text: string
}

describe('the download statistics of a release', () => {
  // A release that stops working after a number of steps. Like on GitHub, a name can only be there once
  const update = async (files: File[], steps = Infinity) => {
    const step = () => {
      if (steps-- <= 0) {
        throw new Error('stopped')
      }
    }
    const checkName = (name: string) => {
      if (files.some(x => x.name === name)) {
        throw new Error(`${name} already exists`)
      }
    }
    await replaceStatistics([...files], {
      upload: async (name) => {
        step()
        checkName(name)
        const file = { name, text: 'new' }
        files.push(file)
        return file
      },
      rename: async (file, name) => {
        step()
        checkName(name)
        file.name = name
      },
      remove: async (file) => {
        step()
        files.splice(files.indexOf(file), 1)
      },
    })
  }

  it.each([0, 1])('makes the first file, with %i other files', async (others) => {
    const files = Array.from({ length: others }, () => ({ name: 'homebridge-example.tar.gz', text: '' }))
    await update(files)
    expect(findStatistics(files)).toEqual({ name: STATISTICS, text: 'new' })
  })

  it.each([0, 1, 2])('always has statistics when it stops after %i steps, and the next run repairs it', async (steps) => {
    const files = [
      { name: STATISTICS, text: 'old' },
    ]
    await expect(update(files, steps)).rejects.toThrow('stopped')
    expect(findStatistics(files)).toBeDefined()

    await update(files)
    expect(files).toEqual([
      { name: STATISTICS, text: 'new' },
    ])
  })
})
