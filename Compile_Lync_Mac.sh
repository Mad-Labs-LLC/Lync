#!/usr/bin/env zsh
# Makes the programs for all systems in the Lync folder. Needs Node and Lune.
set -euo pipefail

cd -- "$(cd -- "$(dirname "$0")" && pwd -P)"

lune run Compile_Plugin.lua

cd Lync

npm ci

npx --yes pkg@5.8.1 package.json --no-bytecode --public-packages "*" --public

echo "Build complete"
