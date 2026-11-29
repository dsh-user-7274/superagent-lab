# teamctl.ps1 — thin wrapper around teamctl.mjs for Windows PowerShell.
# Usage: .\scripts\team\teamctl.ps1 enable --profile team --create
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot 'teamctl.mjs'
& node $script @args
exit $LASTEXITCODE
