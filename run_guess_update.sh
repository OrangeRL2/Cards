#!/usr/bin/env bash
# Local WSL entry point only. Do not install this on the Oracle server.
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
if [[ ! -f update-holodori-guess.sh ]]; then
  echo '[guess-update] Missing local update-holodori-guess.sh' >&2
  exit 1
fi
bash ./update-holodori-guess.sh "$@"
if [[ -f tests/check-guess-difficulty-coverage.js ]]; then
  node tests/check-guess-difficulty-coverage.js
fi
