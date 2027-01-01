/**
 * What the container reports about a plugin.
 *
 * The container only says what it saw. Whether a problem stops a plugin is decided outside, in `levels.ts`: the
 * plugin's own code runs in here, so it must not be able to choose how serious its own problems are.
 */

export type CheckId
  // package.json
  = | 'installs'
    | 'licence'
    | 'homepage'
    | 'bugs-url'
    | 'keyword'
    | 'extra-keywords'
    | 'transport-keywords'
    | 'no-install-scripts'
    | 'no-script-privileges'
    | 'node-versions'
    | 'homebridge-version'
    | 'loads'
    | 'no-bundled-homebridge'
    | 'not-deprecated'
    | 'recent-version'
    | 'not-a-beta'
    | 'npm-dependencies'
    | 'npm-provenance'
  // config.schema.json
    | 'schema-exists'
    | 'schema-valid'
    | 'schema-required-list'
    | 'plugin-alias'
    | 'alias-matches-code'
    | 'platform-plugin'
    | 'name-setting'
  // The code
    | 'no-critical-vulnerabilities'
    | 'no-high-vulnerabilities'
    | 'no-dynamic-code'
    | 'no-dynamic-require'
    | 'no-unsafe-commands'
    | 'no-secret-files'
    | 'no-env-files'
    | 'readable-code'
    | 'free-to-use'
    | 'stable-accessory-id'
  // Running it
    | 'runs-here'
    | 'starts-without-settings'
    | 'starts-with-settings'
    | 'survives-network-failure'
    | 'survives-wrong-settings'
    | 'no-secrets-in-log'
    | 'no-made-up-state'
    | 'writes-in-storage'
    | 'clean-shutdown'
    | 'frees-port'
  // GitHub (these are checked outside the container)
    | 'source-public'
    | 'issues-enabled'
    | 'security-reporting'
    | 'not-archived'
    | 'github-releases'
    | 'github-version'
    | 'github-name'
    | 'fork-alias'
    | 'fork-differs'

/**
 * - `pass`: it is fine
 * - `problem`: something was found
 * - `skipped`: the check does not apply to this plugin
 * - `error`: the check itself did not work, such as a website that did not answer. That is not the plugin's fault
 */
export type Outcome = 'pass' | 'problem' | 'skipped' | 'error'

export interface Finding {
  check: CheckId
  outcome: Outcome
  message: string
  // All files or paths it is about. A person's decision about a finding only covers these
  where?: string[]
}
