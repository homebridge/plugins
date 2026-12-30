#!/usr/bin/env bash
# Packs a plugin into the same file that `npm publish` sends to npm, but publishes nothing. For check-plugin.yml.
#
#   scripts/pack-plugin.sh <folder of the plugin> <new folder for the package>
#
# GITHUB_OUTPUT gets the name of the plugin, and the path of the package.
set -euo pipefail

plugin=$1
output=$2

mkdir "$output"
target=$(cd "$output" && pwd)
(cd "$plugin" && npm pack --pack-destination "$target")

files=("$output"/*.tgz)
if [ ! -f "${files[0]}" ] || [ "${#files[@]}" != 1 ]; then
  echo '::error::npm pack did not make one package'
  exit 1
fi

# From the package, as that is what gets checked
name=$(tar -xzOf "${files[0]}" package/package.json | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).name')
{
  echo "plugin=$name"
  echo "package=${files[0]}"
} >> "$GITHUB_OUTPUT"
