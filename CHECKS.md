<!-- Made by scripts/write-checks-page.js. Do not change it by hand. -->

# All checks for certified plugins

This is the technical list, for developers. [Certified by Homebridge](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge) explains how it works.

The shield shows what happens when a plugin does not pass a check:

- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **Red:** the plugin is not certified until this is fixed.
- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **Orange:** the plugin can be certified, but users see a warning. With a ✱, a **new** plugin has to fix it first.
- <img src="assets/shields/not-checked.svg" width="18" height="18" align="top" alt="grey"> **Grey:** this is not always wrong, so someone from the Homebridge team looks at it once.

The name under each check, such as `installs`, is the one that our files and workflows use.

<a id="install"></a>

## 1. It installs without problems

- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **It installs**<br>`installs`: npm can install it, on a computer with a normal Homebridge.
- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **It has the `homebridge-plugin` keyword, which Homebridge needs to load it**<br>`keyword`: In `keywords` of `package.json`.
- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **It runs no script when it is installed**<br>`no-install-scripts`: No `preinstall`, `install` or `postinstall` in `package.json`.
- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **It does not bring its own copy of Homebridge**<br>`no-bundled-homebridge`: `homebridge` and `hap-nodejs` are not in `dependencies`. Put `homebridge` in `devDependencies`.
- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **The packages it uses come from npm**<br>`npm-dependencies`: Not from a link to a website or a git repository.
- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **Its normal version on npm is not a beta**<br>`not-a-beta`: Such as `2.0.0-beta.1`. Publish a beta with `npm publish --tag beta`.

<a id="versions"></a>

## 2. It supports the current versions of Homebridge and Node.js

- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **It supports the current Homebridge version**<br>`homebridge-version`: `engines.homebridge` includes the current stable version.
- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **It supports Node 22, 24 and 26** ✱<br>`node-versions`: All [supported LTS versions](https://github.com/homebridge/homebridge/wiki/How-To-Update-Node.js), in `engines.node`.

<a id="start"></a>

## 3. Homebridge starts and stops normally with it

- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **Homebridge can load its code**<br>`loads`
- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **It is a platform plugin**<br>`platform-plugin`: See [platform plugins](https://developers.homebridge.io/#/api/platform-plugins).
- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **Homebridge starts when the plugin has no settings**<br>`starts-without-settings`: A missing or empty setting must not stop Homebridge.
- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **Homebridge starts when the plugin has settings**<br>`starts-with-settings`
- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **It does not keep a port in use after a restart**<br>`frees-port`
- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **It stops in time when Homebridge stops** ✱<br>`clean-shutdown`: Within 12 seconds.
- <img src="assets/shields/not-checked.svg" width="18" height="18" align="top" alt="grey"> **It can run on the computer that does these checks**<br>`runs-here`: Some plugins need Bluetooth or macOS, for example.

<a id="crash"></a>

## 4. It does not crash when something goes wrong

- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **It does not crash without a network or internet**<br>`survives-network-failure`: Such as after a power cut, when the router is still starting.
- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **It does not crash when a setting is wrong**<br>`survives-wrong-settings`: Such as an address with a typing mistake. It can write an error to the log, and do nothing more.

<a id="settings"></a>

## 5. Its settings are correctly defined

- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **It has a settings screen**<br>`schema-exists`: A [`config.schema.json`](https://developers.homebridge.io/#/config-screen/schema), or its own custom one.
- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **The settings screen is valid**<br>`schema-valid`
- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **The settings screen has a `pluginAlias`**<br>`plugin-alias`
- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **The `pluginAlias` matches the code**<br>`alias-matches-code`
- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **A fork has another `pluginAlias` than the original**<br>`fork-alias`
- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **`required` is a list in the settings screen** ✱<br>`schema-required-list`: On the parent object, and not `"required": true` on a single field.
- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **It has a `name` setting** ✱<br>`name-setting`

<a id="safe"></a>

## 6. It is careful with passwords and your system

- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **It does not write passwords or keys to the log**<br>`no-secrets-in-log`: Also not with debug on.
- <img src="assets/shields/not-checked.svg" width="18" height="18" align="top" alt="grey"> **It does not read private keys, SSH files or other secrets**<br>`no-secret-files`: Such as password files.
- <img src="assets/shields/not-checked.svg" width="18" height="18" align="top" alt="grey"> **It does not read `.env` files**<br>`no-env-files`
- <img src="assets/shields/not-checked.svg" width="18" height="18" align="top" alt="grey"> **It does not run text as code, such as with `eval()`**<br>`no-dynamic-code`
- <img src="assets/shields/not-checked.svg" width="18" height="18" align="top" alt="grey"> **It does not choose which code to load while it runs**<br>`no-dynamic-require`: Such as with `require(name)`.
- <img src="assets/shields/not-checked.svg" width="18" height="18" align="top" alt="grey"> **It does not build commands from outside input**<br>`no-unsafe-commands`
- <img src="assets/shields/not-checked.svg" width="18" height="18" align="top" alt="grey"> **Its scripts do not ask for more rights**<br>`no-script-privileges`: Such as with `sudo`.
- <img src="assets/shields/not-checked.svg" width="18" height="18" align="top" alt="grey"> **It only writes files in the Homebridge storage folder**<br>`writes-in-storage`

<a id="open"></a>

## 7. It is free, and its code is public

- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **Its source code is public on GitHub**<br>`source-public`
- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **GitHub has the code of this plugin, and not of another one**<br>`github-name`: The `package.json` on GitHub has the same `name` as on npm. Is the plugin in a folder of the repository? Then set `repository.directory` to that folder.
- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **GitHub has the version that is on npm, or a newer one** ✱<br>`github-version`: A newer one is fine, such as a beta that you are preparing.
- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **It has releases on GitHub** ✱<br>`github-releases`
- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **It has a licence** ✱<br>`licence`
- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **Users can report issues on GitHub** ✱<br>`issues-enabled`
- <img src="assets/shields/not-checked.svg" width="18" height="18" align="top" alt="grey"> **All of its functions are free**<br>`free-to-use`: It has no licence key, trial or paid version. See [Free to use](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge#free-to-use).
- <img src="assets/shields/not-checked.svg" width="18" height="18" align="top" alt="grey"> **All of its code can be read**<br>`readable-code`: It has no ready-made program, and its code is not scrambled.
- <img src="assets/shields/not-checked.svg" width="18" height="18" align="top" alt="grey"> **A fork is not almost the same as the original**<br>`fork-differs`

<a id="details"></a>

## 8. Its information is complete

- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **It has a `homepage`** ✱<br>`homepage`: In `package.json`. It starts with `https://`.
- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **It has a `bugs.url`** ✱<br>`bugs-url`: In `package.json`. It starts with `https://`.
- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **It has more keywords, so users can find it** ✱<br>`extra-keywords`: Next to `homebridge-plugin`, such as the brand.
- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **It has the `supports-hap` or `supports-matter` keyword** ✱<br>`transport-keywords`: See [supported transports](https://github.com/homebridge/plugins#declaring-supported-transports).

<a id="current"></a>

## 9. It is kept up to date

- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **It is not deprecated on npm**<br>`not-deprecated`
- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **Its GitHub repository is not archived**<br>`not-archived`
- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **It had a new version in the last year**<br>`recent-version`: A beta also counts.
- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **Its dependencies have no critical security problems**<br>`no-critical-vulnerabilities`
- <img src="assets/shields/warning.svg" width="18" height="18" align="top" alt="orange"> **Its dependencies have no serious security problems**<br>`no-high-vulnerabilities`

<a id="review"></a>

## 10. Friendly review of the code

- <img src="assets/shields/problem-found.svg" width="18" height="18" align="top" alt="red"> **We found no serious problem in its code**<br>We read the code of each new version. See [a friendly look at your code](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge#a-friendly-look-at-your-code).
