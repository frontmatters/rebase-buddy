#!/usr/bin/env bash
# Runs the sanitization gate over a packaged extension before it is uploaded:
# the .vsix is what users install, so every file in it is checked, not only the
# sources git tracks. `npm run package` calls this right after packaging.
# Usage: bash scripts/check-package.sh rebase-buddy-<version>.vsix
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
vsix="${1:?Usage: scripts/check-package.sh <file.vsix>}"
[[ -f "$vsix" ]] || { echo "No such package: $vsix" >&2; exit 2; }

unpacked=$(mktemp -d); trap 'rm -rf "$unpacked"' EXIT
unzip -q "$vsix" -d "$unpacked"
if ! bash scripts/check-sanitized.sh --dir "$unpacked"; then
  echo "Do not upload $vsix." >&2
  exit 1
fi
