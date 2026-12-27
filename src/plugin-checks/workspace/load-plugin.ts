/**
 * Loads the plugin and reports the platform/accessory names it registers.
 *
 * This runs the plugin's code, so `index.ts` starts it as a process of its own, as the user without any rights.
 * Usage: node load-plugin.ts <folder of the plugin>, with a pipe for the report on descriptor 3
 */
import { readFileSync, writeSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

type ExportsEntry = string | { [condition: string]: ExportsEntry } | null | undefined

export interface LoadReport {
  // Whether there is an initializer function, or null when the plugin could not be loaded
  initializer: boolean | null
  names: string[]
  error?: string
}

/**
 * Best-effort resolution of a package `exports` value to a file path.
 * Prefers the '.' entry (as Node does), then the standard condition keys.
 * Recurses because conditions can be nested, e.g.
 * `{ ".": { "import": { "types": "...", "default": "./dist/index.js" } } }`.
 */
export function resolveExportsEntry(entry: ExportsEntry): string | null {
  if (!entry) {
    return null
  }
  if (typeof entry === 'string') {
    return entry
  }
  if (typeof entry !== 'object') {
    return null
  }
  for (const key of [
    '.',
    'import',
    'require',
    'node',
    'default',
  ]) {
    if (key in entry) {
      const resolved = resolveExportsEntry(entry[key])
      if (resolved) {
        return resolved
      }
    }
  }
  return null
}

async function loadPluginModule(mainPath: string, isESM: boolean): Promise<any> {
  const shouldUseESM = mainPath.endsWith('.mjs') || (mainPath.endsWith('.js') && isESM)

  return shouldUseESM
    ? await import(pathToFileURL(mainPath).href)
    : createRequire(import.meta.url)(mainPath)
}

/**
 * Call the plugin initializer with a stub Homebridge API and record the
 * platform/accessory name(s) it registers, so we can later cross-check
 * them against `config.schema.json`'s `pluginAlias`. Best-effort: any
 * failure here is swallowed (we simply skip the consistency check).
 */
function captureRegisteredNames(initializer: (api: any) => void): string[] {
  try {
    const names: string[] = []
    function stubTarget(): void { /* Proxy target — never actually invoked */ }
    const passthrough: any = new Proxy(stubTarget, {
      get: () => passthrough,
      apply: () => passthrough,
      construct: () => ({}),
    })
    const record = (...args: any[]): void => {
      for (const arg of args) {
        if (typeof arg === 'string' && arg.trim()) {
          names.push(arg)
        }
      }
    }
    const stubApi: any = {
      version: 2.0,
      serverVersion: '1.99.0',
      hap: {
        Service: passthrough,
        Characteristic: passthrough,
        Categories: passthrough,
        uuid: {
          generate: (s: string) => `uuid-${s}`,
        },
        HAPStatus: passthrough,
        HapStatusError: passthrough,
      },
      hapLegacyTypes: passthrough,
      platformAccessory: function PlatformAccessory() {
        return new Proxy({ context: {}, services: [] }, {
          get: () => () => undefined,
        })
      },
      user: {
        storagePath: () => '/tmp',
        configPath: () => '/tmp/config.json',
        persistPath: () => '/tmp',
      },
      on: () => stubApi,
      registerPlatform: (...args: any[]) => record(...args),
      registerAccessory: (...args: any[]) => record(...args),
      publishExternalAccessories: () => undefined,
      registerPlatformAccessories: () => undefined,
      unregisterPlatformAccessories: () => undefined,
      updatePlatformAccessories: () => undefined,
    }

    initializer(stubApi)
    return [
      ...new Set(names),
    ]
  } catch {
    // Initializer threw with the stub API — skip the consistency check.
    return []
  }
}

async function loadPlugin(pluginPath: string): Promise<LoadReport> {
  try {
    const packageJSON = JSON.parse(readFileSync(join(pluginPath, 'package.json'), 'utf8'))
    const main = resolveExportsEntry(packageJSON.exports) || packageJSON.main || './index.js'
    const pluginModules = await loadPluginModule(join(pluginPath, main), packageJSON.type === 'module')

    const initializer = typeof pluginModules === 'function'
      ? pluginModules
      : (pluginModules && typeof pluginModules.default === 'function'
          ? pluginModules.default
          : null)

    return {
      initializer: Boolean(initializer),
      names: initializer
        ? captureRegisteredNames(initializer)
        : [],
    }
  } catch (e) {
    return {
      initializer: null,
      names: [],
      error: e instanceof Error
        ? e.message
        : String(e),
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void loadPlugin(process.argv[2]).then((report) => {
    writeSync(3, JSON.stringify(report))
    // The plugin can have timers or connections that would keep this process open
    process.exit(0)
  })
}
