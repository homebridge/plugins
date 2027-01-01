<!-- Made by scripts/write-checks-page.js. Do not change it by hand. -->

# Automatic Checks

A plugin needs all of these points to be **Certified by Homebridge**. A script checks them, and we read the code for the last one. See [Get Certified](https://developers.homebridge.io/#/certification/get-certified) for how it works, and the [program updates](https://github.com/homebridge/plugins/wiki/Certified-Program-Updates) for what is new.

The name under each check, such as `installs`, is the one that our files and workflows use.

<a id="install"></a>

## 1. It installs without problems

- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It installs**<br>`installs`: npm can install it, on a computer with a normal Homebridge.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It has the `homebridge-plugin` keyword, which Homebridge needs to load it**<br>`keyword`: In `keywords` of `package.json`.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It runs no script when it is installed**<br>`no-install-scripts`: No `preinstall`, `install` or `postinstall` in `package.json`.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It does not bring its own copy of Homebridge**<br>`no-bundled-homebridge`: `homebridge` and `hap-nodejs` are not in `dependencies`. Put `homebridge` in `devDependencies`.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **The packages it uses come from npm**<br>`npm-dependencies`: Not from a link to a website or a git repository.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **Its normal version on npm is not a beta**<br>`not-a-beta`: Such as `2.0.0-beta.1`. Publish a beta with `npm publish --tag beta`.

<a id="versions"></a>

## 2. It supports the current versions of Homebridge and Node.js

- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It supports the current Homebridge version**<br>`homebridge-version`: `engines.homebridge` includes the current stable version.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It supports Node 22, 24 and 26**<br>`node-versions`: All [supported LTS versions](https://github.com/homebridge/homebridge/wiki/How-To-Update-Node.js), in `engines.node`.

<a id="start"></a>

## 3. Homebridge starts and stops normally with it

- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **Homebridge can load its code**<br>`loads`
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It is a platform plugin**<br>`platform-plugin`: See [platform plugins](https://developers.homebridge.io/#/api/platform-plugins).
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **Homebridge starts when the plugin has no settings**<br>`starts-without-settings`: A missing or empty setting must not stop Homebridge.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **Homebridge starts when the plugin has settings**<br>`starts-with-settings`
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It does not keep a port in use after a restart**<br>`frees-port`
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It stops in time when Homebridge stops**<br>`clean-shutdown`: Within 12 seconds.

<a id="crash"></a>

## 4. It does not crash when something goes wrong

- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It does not crash without a network or internet**<br>`survives-network-failure`: Such as after a power cut, when the router is still starting.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It does not crash when a setting is wrong**<br>`survives-wrong-settings`: Such as an address with a typing mistake, or a port that is too high. We try these one at a time, and only when the limits in `config.schema.json` allow them. The plugin can write an error to the log, and do nothing more.

<a id="settings"></a>

## 5. Its settings are correctly defined

- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It has a settings screen**<br>`schema-exists`: A [`config.schema.json`](https://developers.homebridge.io/#/config-screen/schema), or its own custom one.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **The settings screen is valid**<br>`schema-valid`
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **`required` is a list in the settings screen**<br>`schema-required-list`: On the parent object, and not `"required": true` on a single field.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **The settings screen has a `pluginAlias`**<br>`plugin-alias`
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **The `pluginAlias` matches the code**<br>`alias-matches-code`
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **A fork has another `pluginAlias` than the original**<br>`fork-alias`
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It has a `name` setting**<br>`name-setting`

<a id="safe"></a>

## 6. It is careful with passwords and your system

- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It does not write passwords or keys to the log**<br>`no-secrets-in-log`: Also not with debug on, and not as a part of an address, such as `mqtt://user:password@192.168.1.10`.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **A sensor, lock or garage door does not say that all is safe when the plugin does not know**<br>`no-made-up-state`: Such as "no smoke" or "locked" without internet. An error is better: the Home app then shows "No Response". _If the script finds this, we look at it first._
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It does not read private keys, SSH files or other secrets**<br>`no-secret-files`: Such as password files. _If the script finds this, we look at it first._
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It does not read `.env` files**<br>`no-env-files`: _If the script finds this, we look at it first._
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It does not run text as code, such as with `eval()`**<br>`no-dynamic-code`: _If the script finds this, we look at it first._
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It does not choose which code to load while it runs**<br>`no-dynamic-require`: Such as with `require(name)`. _If the script finds this, we look at it first._
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It does not build commands from outside input**<br>`no-unsafe-commands`: _If the script finds this, we look at it first._
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **Its scripts do not ask for more rights**<br>`no-script-privileges`: Such as with `sudo`. _If the script finds this, we look at it first._
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It only writes files in the Homebridge storage folder**<br>`writes-in-storage`: _If the script finds this, we look at it first._

<a id="open"></a>

## 7. It is free, and its code is public

- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **All of its functions are free**<br>`free-to-use`: It has no licence key, trial or paid version. See [Free to use](https://developers.homebridge.io/#/certification/get-certified#free-to-use). _If the script finds this, we look at it first._
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **Its source code is public on GitHub**<br>`source-public`
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **GitHub has the code of this plugin, and not of another one**<br>`github-name`: The `package.json` on GitHub has the same `name` as on npm. Is the plugin in a folder of the repository? Then set `repository.directory` to that folder.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **GitHub has the version that is on npm, or a newer one**<br>`github-version`: A newer one is fine, such as a beta that you are preparing.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It has releases on GitHub**<br>`github-releases`
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **All of its code can be read**<br>`readable-code`: It has no ready-made program, and its code is not scrambled. _If the script finds this, we look at it first._
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It has a licence**<br>`licence`
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **Users can report issues on GitHub**<br>`issues-enabled`
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **A fork is not almost the same as the original**<br>`fork-differs`: _If the script finds this, we look at it first._

<a id="details"></a>

## 8. Its information is complete

- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It has a `homepage`**<br>`homepage`: In `package.json`. It starts with `https://`.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It has a `bugs.url`**<br>`bugs-url`: In `package.json`. It starts with `https://`.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **People can report a security problem in private on GitHub**<br>`security-reporting`: In the settings of your repository, go to "Advanced Security" and enable "Private vulnerability reporting". It needs no new version.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It has more keywords, so users can find it**<br>`extra-keywords`: Next to `homebridge-plugin`, such as the brand.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It has the `supports-hap` or `supports-matter` keyword**<br>`transport-keywords`: See [supported transports](https://github.com/homebridge/plugins#declaring-supported-transports).

<a id="current"></a>

## 9. It is kept up to date

- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It is not deprecated on npm**<br>`not-deprecated`
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **Its GitHub repository is not archived**<br>`not-archived`
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **It had a new version in the last year**<br>`recent-version`: A beta also counts.
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **Its dependencies have no critical security problems**<br>`no-critical-vulnerabilities`
- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **Its dependencies have no serious security problems**<br>`no-high-vulnerabilities`

<a id="review"></a>

## 10. Friendly review of the code

- <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="18" height="18" align="top" alt=""> **We found no serious problem in its code**<br>A script cannot do this one. See [a friendly look at your code](https://developers.homebridge.io/#/certification/get-certified#a-friendly-look-at-your-code), and [common mistakes](https://developers.homebridge.io/#/certification/common-mistakes).

## Plugins that our computer cannot start

Some plugins need Bluetooth or macOS, for example. The computer that does these checks does not have that, so it cannot start them. This is not a problem with the plugin, and it can still be certified. We look at this part when we read the code. In our files, this is `runs-here`.

## Questions about the code

The script also asks a question when it sees something in the code that is often a mistake. It can be wrong, so please look at it. A question never stops a plugin and does not change its shield. We also look at it when we read the code.

- **The ID of an accessory is not made from a name or an address**<br>`stable-accessory-id`: When a user changes that name or address, the Home app gets a new accessory, and the old one is gone with its room and automations. See [common mistakes](https://developers.homebridge.io/#/certification/common-mistakes#a-small-change-in-the-settings-makes-a-new-accessory).

## Tips

The script also gives a tip about these. They are good for your users, but you do not have to do them. A tip never stops a plugin and does not change its shield.

- **npm shows that the package was built from its public code**<br>`npm-provenance`: This is called provenance. Then users know that nobody changed the package on the way to npm. You get it when a GitHub workflow publishes your plugin with [trusted publishing](https://docs.npmjs.com/trusted-publishers), and that also needs no npm token.
