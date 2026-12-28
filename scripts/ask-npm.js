import { setTimeout as sleep } from 'node:timers/promises'

const AT_THE_SAME_TIME = 8
const PAUSE_SECONDS = 30
// Of all pauses together, as the jobs have a time limit
const MAX_PAUSE_SECONDS = 8 * 60

/**
 * Asks npm for the newest version of each plugin, a few at a time. A plugin without an answer is left out.
 *
 * It asks for the whole package, like `npm install` does. npm has that in its cache. The smaller addresses, such as
 * `/<name>/latest`, are not in the cache, and npm refuses them after some hundreds of requests (HTTP 429).
 * If npm still refuses, all requests wait as long as it says, and the refused ones are done again.
 *
 * `pick` gets the `package.json` of the version. Without `full` it has no more than what an install needs.
 */
export async function askNpm(names, pick, { full = false, wait = sleep } = {}) {
  const answers = {}
  const queue = [...names]
  let paused = 0
  let pause

  const ask = async (name) => {
    const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}`, {
      headers: {
        accept: full
          ? 'application/json'
          : 'application/vnd.npm.install-v1+json',
      },
      signal: AbortSignal.timeout(30_000),
    })
    const seconds = Number(res.headers.get('retry-after')) || PAUSE_SECONDS
    if (res.status === 429 && (pause || paused + seconds <= MAX_PAUSE_SECONDS)) {
      queue.push(name)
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
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }
    const { 'dist-tags': tags, versions } = await res.json()
    answers[name] = pick(versions[tags.latest])
  }

  await Promise.all(Array.from({ length: AT_THE_SAME_TIME }, async () => {
    while (queue.length > 0) {
      await pause
      const name = queue.shift()
      if (name === undefined) {
        break
      }
      try {
        await ask(name)
      } catch (e) {
        console.error(`${name}: could not ask npm as ${e.message}`)
      }
    }
  }))
  return answers
}
