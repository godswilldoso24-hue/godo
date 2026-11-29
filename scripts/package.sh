#!/usr/bin/env bash
# Builds the zip that gets uploaded to the Chrome Web Store.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p "require('./extension/manifest.json').version")
mkdir -p dist
out="dist/godo-extension-$version.zip"
rm -f "$out"
(cd extension && zip -qr "../$out" . -x ".*")
echo "Built $out"
