#!/usr/bin/env bash
# Thin wrapper around teamctl.mjs for bash users (Linux, macOS, WSL, Git Bash).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node "$here/teamctl.mjs" "$@"
