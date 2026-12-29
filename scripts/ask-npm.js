import { setTimeout as sleep } from 'node:timers/promises'

const AT_THE_SAME_TIME = 8
const PAUSE_SECONDS = 30
// Of all pauses together, as the jobs have a time limit
const MAX_PAUSE_SECONDS = 8 * 60

/**
 * Asks npm all questions, a few at a time. `questions` has the address of each one. `read` gets the answer and makes the
 * result of it. A question without an answer is left out.
 *
 * `onMissing` hears about each one that npm does not have.
 *
 * If npm wants fewer requests (HTTP 429), all requests wait as long as it says, and the refused ones are done again.
 */
export async function askAll(questions, read, { accept = 'application/json', wait = sleep, onMissing } = {}) {
  const answers = {}
  const queue = Object.keys(questions)
  let paused = 0
  let pause

  const ask = async (key) => {
    const res = await fetch(questions[key], {
      headers: { accept },
      signal: AbortSignal.timeout(30_000),
    })
    const seconds = Number(res.headers.get('retry-after')) || PAUSE_SECONDS
    if (res.status === 429 && (pause || paused + seconds <= MAX_PAUSE_SECONDS)) {
      queue.push(key)
      if (!pause) {
        paused += seconds
        console.error(`npm wants fewer requests, so wait ${seconds} seconds`)
        pause = wait(seconds * 1000).then(() => {
          pause = undefined
        })
      }
      await pause
      return
    }
    if (res.status === 404) {
      onMissing?.(key)
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }
    answers[key] = read(await res.json(), key)
  }

  await Promise.all(Array.from({ length: AT_THE_SAME_TIME }, async () => {
    while (queue.length > 0) {
      await pause
      const key = queue.shift()
      if (key === undefined) {
        break
      }
      try {
        await ask(key)
      } catch (e) {
        console.error(`${key}: could not ask npm as ${e.message}`)
      }
    }
  }))
  return answers
}

/**
 * Asks npm for the newest version of each plugin. A plugin without an answer is left out.
 *
 * It asks for the whole package, like `npm install` does. npm has that in its cache. The smaller addresses, such as
 * `/<name>/latest`, are not in the cache, and npm refuses them after some hundreds of requests.
 *
 * `pick` gets the `package.json` of the version, and the whole package. Without `full` they have no more than what an
 * install needs.
 */
export function askNpm(names, pick, { full = false, wait, onMissing } = {}) {
  return askAll(
    Object.fromEntries(names.map(name => [
      name,
      `https://registry.npmjs.org/${encodeURIComponent(name)}`,
    ])),
    pkg => pick(pkg.versions[pkg['dist-tags'].latest], pkg),
    {
      wait,
      onMissing,
      ...(!full && { accept: 'application/vnd.npm.install-v1+json' }),
    },
  )
}
