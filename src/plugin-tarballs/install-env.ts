/**
 * The environment for `npm install` of a plugin. Nothing of the plugin or its dependencies may run here, as this job can
 * change the bundles that all users get.
 */
export function getInstallEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  return {
    ...env,
    // npm does not need it
    GITHUB_TOKEN: undefined,
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_update_notifier: 'false',
    npm_config_auto_install_peers: 'true',
    npm_config_global_style: 'true',
    npm_config_ignore_scripts: 'true',
    // A dependency from git can run code even without scripts
    npm_config_allow_git: 'none',
    npm_config_package_lock: 'false',
    npm_config_loglevel: 'error',
  }
}
