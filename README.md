<p align="center">
  <a href="https://github.com/homebridge/homebridge"><img src="https://raw.githubusercontent.com/homebridge/branding/latest/logos/homebridge-color-round-stylized.png" height="140" alt="Logo"></a>
</p>

<span align="center">

# Plugins

</span>

Information and resources for Homebridge plugins.

Create [an issue](https://github.com/homebridge/plugins/issues/new/choose) to:

- get your plugin [Certified by Homebridge](#certified-by-homebridge)
- request an icon for a certified plugin
- ask to [co-maintain your plugin with Homebridge](#co-maintained-with-homebridge), under the `@homebridge-plugins/` name
- hand over a plugin that you no longer want to maintain
- request to maintain an unmaintained plugin listed [here](https://github.com/homebridge/plugins/wiki/Unmaintained-Plugins)

More info on these topics can be found below.

## Certified By Homebridge

<img align="right" src="https://raw.githubusercontent.com/homebridge/branding/latest/logos/homebridge-certified.svg" width="96" alt="">

A plugin is **Certified by Homebridge** when it meets [all our requirements](CHECKS.md). There are two steps: automatic checks, and [a friendly look at its code](https://developers.homebridge.io/#/certification/get-certified#a-friendly-look-at-your-code). After that, each new version is checked automatically. The [Homebridge UI](https://github.com/homebridge/homebridge-config-ui-x) shows the result as a shield next to each plugin, from v5.32.0:

|                                                                      Shield                                                                      | Result                      | Meaning                                                                                                          |
| :----------------------------------------------------------------------------------------------------------------------------------------------: | --------------------------- | ---------------------------------------------------------------------------------------------------------------- |
|  <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/certified.svg" width="24" height="24" align="top" alt="">  | **Certified by Homebridge** | The plugin meets all our requirements. We recommend these plugins over plugins that are not certified.           |
|   <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/applied.svg" width="24" height="24" align="top" alt="">   | **Awaiting certification**  | The plugin is in the program. It waits for our checks, for a look at its code, or for a change by its developer. |
| <img src="https://raw.githubusercontent.com/homebridge/plugins/latest/assets/shields/not-applied.svg" width="24" height="24" align="top" alt=""> | **Not checked**             | Nobody asked us to certify this plugin. This does not mean that something is wrong.                              |

The [Certified by Homebridge](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge) wiki page explains the shield, and shows [the 10 things that we look at](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge#the-checks).

### For Plugin Developers

The developer docs have everything about this:

- [Get Certified](https://developers.homebridge.io/#/certification/get-certified): how it works, the badges, and the rules for forks
- [Automatic Checks](https://developers.homebridge.io/#/certification/checks): every single check, also in [`CHECKS.md`](CHECKS.md)
- [Common Mistakes](https://developers.homebridge.io/#/certification/common-mistakes): what we find most often when we read the code
- [Program Updates](https://github.com/homebridge/plugins/wiki/Certified-Program-Updates): new rules and other changes, with dates

In short: open a [Get Certified](https://github.com/homebridge/plugins/issues/new?template=1_check-request.yml) request. You only do this once. There are two steps:

1. **Automatic checks.** They start by themselves, and you have the result after a few minutes.
2. **A friendly look at your code.** When the checks pass, we read the code. Then we certify the plugin, or tell you what we would like to see changed first. This can take a few days.

Is this your first plugin? You are very welcome, and nobody expects it to be perfect. If something is not clear, ask on your request or on the [Homebridge Discord](https://discord.gg/A7nCjbz).

After that, each new stable version is checked automatically. A certified plugin stays green, until we find something that has to change. This can also happen without a new version, for example when a plugin had no release for a year.

Certified plugins:

- have a green shield, and a higher place in the search results of the Homebridge UI
- can show the [**Donate**](https://github.com/homebridge/homebridge/wiki/Donation-Links) heart
- get a [bundle](#plugin-bundles), which makes installing them faster
- can have their own [icon](https://github.com/homebridge/plugins/issues/new?template=2_icon-request.yml)
- can show a [**Certified by Homebridge** badge](https://developers.homebridge.io/#/certification/get-certified#badges) in their README

You keep full control of your GitHub repository and npm package.

If you no longer wish to maintain your plugin, please tell us. We can help to find a new owner, or take over the repository until there is a new maintainer.

#### Test Your Plugin Before You Publish

You can run our automatic checks on your code before you publish a version. GitHub does the work, so you need nothing on your computer.

1. Add this file to the repository of your plugin, as `.github/workflows/homebridge-checks.yml`:

   ```yaml
   name: Homebridge Checks

   on: [push, workflow_dispatch]

   permissions:
     contents: read

   jobs:
     check:
       uses: homebridge/plugins/.github/workflows/check-plugin.yml@latest
   ```

2. Push it. GitHub builds your plugin, packs it with `npm pack`, and runs the checks. This takes about 5 minutes.
3. Open the run on the **Actions** page of your repository. The result is in its summary. The run is red when something must be fixed, or when the checks could not finish.

Good to know:

- Nothing is published, and your plugin is not certified by this. For that, open a [Get Certified](https://github.com/homebridge/plugins/issues/new?template=1_check-request.yml) request.
- It cannot check what is only there after you publish, such as the version on npm and your releases on GitHub. For a fork, it does not compare the `pluginAlias` with the original.
- It runs `npm install` and `npm run build`. Does your plugin need something else? Then add `with:` under the `uses:` line, with `install_cmd`, `build_cmd`, or `directory` for a plugin in a folder of the repository.

<details>
  <summary>On your own computer, with Docker</summary>

You need Node.js 24 or later, and Docker has to run. Run `npm pack` in the folder of your plugin. Clone this repository, copy the `.tgz` file into it, and run this there, with your own names:

```sh
npm ci
npm ci --prefix src/plugin-checks/workspace
npm run plugin-checks:build
env INPUT_PLUGIN=homebridge-example 'INPUT_PACKAGE-PATH=homebridge-example-1.0.0.tgz' node src/plugin-checks/index.js
```

The result is also in `src/plugin-checks/preview/report.md`. For the next try, copy the new file and only run the last command again.

</details>

### Verified By Homebridge

**Certified by Homebridge** replaces the **Verified By Homebridge** program, where the Homebridge team reviewed plugins by hand. All [verified plugins](https://github.com/homebridge/plugins/wiki/Verified-Plugins) are in the new program. They start from the beginning, like all others: they are orange until they passed both steps. Their developers do not have to ask for this.

The old program had limits, which the new one solves:

- **One plugin for each brand.** A better fork was refused when the original was already verified. Now every plugin can be certified.
- **One review, and never again.** A later version could have a problem and still be verified. Now each new stable version is checked.
- **Long waits.** A person had to do every review, so requests waited for weeks or months. Now the author has the result of the checks after a few minutes.

[Why we changed](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge#why-we-changed) has more examples, and what the checks still cannot do.

## Co-Maintained With Homebridge

<img align="right" src="https://raw.githubusercontent.com/homebridge/branding/latest/logos/homebridge-co-maintained.svg" width="96" alt="">

You can move your plugin to the Homebridge Plugins organization, and keep working on it yourself. It is then published as `@homebridge-plugins/homebridge-example`. We used to call these **scoped plugins**.

What you get:

- **Your plugin has a future.** If you have no more time one day, the Homebridge team can find someone to continue. Users do not have to look for a fork.
- **More trust.** The name shows users that the author and the Homebridge team look after the plugin together.
- **An easy move for your users.** The Homebridge UI helps them to switch from the old name. Their accessories, rooms, scenes and automations stay.
- **Releases from GitHub.** You publish to npm with GitHub Actions.

Good to know:

- You stay the maintainer. The Homebridge team also has access to the repository.
- The GitHub repository and the npm package move to the organization, and stay there.
- The two steps to get certified are the same as for all other plugins. A plugin does not have to be co-maintained to be certified.

Open a [co-maintain request](https://github.com/homebridge/plugins/issues/new?template=3_transfer-request.yml) to ask for this. The [wiki page](https://github.com/homebridge/plugins/wiki/Co-maintained-with-Homebridge) has more information, and a list of these plugins.

### Hand Over a Plugin

If you no longer want to maintain your plugin, use the same form. See the [Unmaintained Plugins](https://github.com/homebridge/plugins/wiki/Unmaintained-Plugins) wiki page.

## Maintain a Plugin

See the [Unmaintained Plugins](https://github.com/homebridge/plugins/wiki/Unmaintained-Plugins) wiki page for more information about maintaining an unmaintained plugin, and a current list of plugins that need a new maintainer.

## Declaring Supported Transports

A plugin should declare which transports it publishes accessories over. A new plugin has to do this before it can be [Certified by Homebridge](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge). Use one or both of these `package.json` keywords alongside the `homebridge-plugin` keyword:

- `supports-hap` — the plugin publishes accessories over HAP (HomeKit)
- `supports-matter` — the plugin registers Matter accessories itself

```json
{
  "keywords": [
    "homebridge-plugin",
    "supports-hap",
    "supports-matter"
  ]
}
```

Declare all the transports you support — the Homebridge UI reads a declaration as complete. From Homebridge UI v5.28.0:

- Plugins declaring `supports-matter` show a Matter badge on their plugin card.
- A plugin declaring `supports-matter` without `supports-hap` is treated as Matter-only — its new child bridges default to Matter enabled and HAP disabled, so users are not shown a HAP QR code that would pair an empty bridge.

Only add `supports-matter` if your plugin registers Matter accessories itself — it is not for plugins that simply produce HAP accessories, since Homebridge can bridge those to Matter regardless.

See the [Matter Plugins](https://github.com/homebridge/homebridge/wiki/Matter-Plugins) wiki page for the full convention.

## Plugin Bundles

The purpose of this is to help make the plugin installation process faster and more reliable.

<details>
  <summary>View/Hide Information</summary>

### Why This Is Needed

Homebridge plugins are published and distributed to the NPM registry and installed using the `npm` cli tool.

While `npm` works for the most part, later versions have become increasingly resource hungry and prone to failure on low powered devices with limited RAM and slow disk I/O (such as a Raspberry Pi).

When using `npm` to install a plugin, it has to individually fetch the metadata, and download, verify and extract the tarball for every dependency a plugin has. This can result in hundreds of HTTP requests every time a plugin is installed or updated. An error during any of these operations will often result in the plugin failing to install or update.

This project pre-bundles the plugins that were certified, or verified before that, making them available to download, with all their dependencies, in a single tarball. Additionally, a SHA256 sum of the tarball is available so the integrity of the bundle can be verified after being downloaded to the user's system.

A plugin installed via a bundle from this repo can be downloaded and installed in seconds, compared to the minutes it might take for some plugins on the same hardware.

### How The Bundle Generation Process Works

Every 24 hours, a job is executed using GitHub Actions to check for updates made to these plugins.

Plugins that require updates are then:

1. Installed using `npm` in a clean work directory, post install scripts are disabled;
2. then a `.tar.gz` bundle is created for the plugin, including all its dependencies;
3. then a `.sha256` checksum file is generated for the bundle;
4. finally the resulting tarball and checksum file are uploaded to [this repo](https://github.com/homebridge/plugins/releases).

There is one release per letter, using the first letter of the plugin name without the scope and the `homebridge-` prefix. For example, `homebridge-example` and `@scope/homebridge-example` are both in the `bundles-e` release. Names which start with anything else are in `bundles-other`. The `v1` and `v2` releases are for older versions of the Homebridge UI.

The most recent version of a plugin is always retained in [this repo](https://github.com/homebridge/plugins/releases). The version before it is also retained while there is room, as GitHub limits how many files a release can hold. Older versions are purged automatically.

### How Plugins Are Installed Via Bundles

Bundles are only used on certain systems:

- Debian-based Linux ([via apt package](https://github.com/homebridge/homebridge-apt-pkg)): requires apt package update (=>1.0.27)
- Docker: requires image update (=>2022-07-07)
- Synology DSM 7: requires package update via DSM Package Center (=>3.0.7)

When a user requests a plugin to be installed or updated via the Homebridge UI the following workflow is executed:

1. Check if running on a compatible system
2. Check if a download bundle is available for the requested version. Only plugins that are certified, or were verified before, have one
3. Download the `.sha256` checksum for the bundle
4. Download the `.tar.gz` tarball
5. Check the integrity of the tarball against the checksum
6. Create a backup of the existing plugin installation (if already installed)
7. Extract the tarball
8. Run `npm rebuild` in the plugin's root directory to have any post install scripts executed locally
9. Update the local `package.json` with the plugin and its version

If the extraction, or `npm rebuild` steps fail, the old version of the plugin will be restored.

If at any step, the process fails, the Homebridge UI will fall back to using `npm` to complete the installation.

### Download Statistics

This project may impact the download stats for plugins provided by the NPM registry.

As such download stats are available via the `download-statistics.json` file in each release, for example [this one](https://github.com/homebridge/plugins/releases/download/v2.0.0-1/download-statistics.json). Each file contains the total downloads from that release for each plugin in it, as well as the download count for each version (including old versions that have been purged).

The `download-statistics.json` files are updated every 24 hours.

If you are accessing the file programmatically, you will need to add a `nonce` query string to the URL to prevent it being redirected to an older (deleted) version of the file. E.g. `/download-statistics.json?nonce=1657193776`.

### FAQ

#### How do I get my plugin included?

Plugins that were [certified](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge) once are automatically included, and so are plugins that were verified before that. A plugin on hold is not.

#### What happens if a user attempts to install the latest version of my plugin before the bundle is created?

The plugin will be installed directly from the NPM registry instead.

#### How do I exclude my plugin from being bundled by this project?

Create a pull request adding your plugin's name to the `pluginFilter: string[]` array in the [src/plugin-tarballs/index.ts](./src/plugin-tarballs/index.ts) file.

</details>

## Community

The [#plugin-development](https://discord.gg/A7nCjbz) channel in the official Homebridge Discord server is where Homebridge plugin developers can get tips and advice from other developers and the Homebridge project team.

<span align="center">

[![Homebridge Discord](https://discordapp.com/api/guilds/432663330281226270/widget.png?style=banner2)](https://discord.gg/kqNCe2D)

</span>

## Credits

- Thanks to [@hjdhjd](https://github.com/hjdhjd) for the _for-the-badge_ style badge!

## License

Copyright (c) 2024-2026 Homebridge
Copyright (c) 2022-2024 oznu

This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the [GNU General Public License](./LICENSE) for more details.
