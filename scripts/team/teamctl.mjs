#!/usr/bin/env node
/**
 * teamctl — turn a DSH profile into an Agent Teams profile, verify it, and start it.
 *
 * Agent Teams is a shipped-but-optional DSH bundle. Enabling it means adding
 * `@deepseek-ai/dsh-experimental-agent-team-profile` to the profile's
 * `dsh.profile.bundles` list and restarting that profile. The bundle adds a Team
 * service, the nine team tools, and the Web roster/task-board panel, and it
 * disables the legacy global subagent tools so the names do not collide.
 *
 * The script only reads and writes the profile manifest. It never edits a
 * running process and never touches session logs.
 *
 * Run `node teamctl.mjs help` for usage.
 */

import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const BUNDLE = '@deepseek-ai/dsh-experimental-agent-team-profile'
const TEAM_PACKAGES = {
  'agent-team': '@deepseek-ai/dsh-experimental-agent-team',
  'tool-agent-team': '@deepseek-ai/dsh-experimental-tool-agent-team',
  'ui-agent-team': '@deepseek-ai/dsh-experimental-client-ui-agent-team',
}
const LEGACY_TOOLS = ['tool-subagent', 'tool-subagent-control', 'tool-subagent-list-agents', 'tool-subagent-fork']
const DURABLE_STORAGE = 'session-persistence-jsonl'
const DEFAULT_PROFILE = 'team'
const DEFAULT_TEMPLATE = 'web'

const USAGE = `teamctl — manage the experimental DSH Agent Teams bundle for one profile

Usage:
  node teamctl.mjs <command> [options] [-- dsh-app-args...]

Commands:
  enable      Add the Agent Teams bundle to a profile (creates the profile with
              --create when it does not exist yet) and verify the composition.
  disable     Remove the bundle again (session logs are left untouched).
  verify      Print whether the profile currently composes the Team rows.
  start       Verify, then run \`dsh --profile <name>\`; arguments after -- go
              to the DSH app (for example: -- --port 8080 --no-open).
  brief       Print the Lead and worker role briefs to paste into a Lead session.
  help        Show this help.

Options:
  --profile <name>     Profile to manage (default: ${DEFAULT_PROFILE}).
  --dsh-home <path>    Harness home (default: $DSH_HOME or ~/.dsh).
  --create             Initialize a missing profile from a shipped template.
  --template <name>    Shipped template for --create (default: ${DEFAULT_TEMPLATE}).
  --json               Machine-readable output for verify/enable/disable.
  --help, -h           Show this help.

Environment:
  DSH_HOME             Harness home, unless --dsh-home or an explicit value is used.
  DSH_BIN              dsh executable (default: dsh).

Examples:
  node teamctl.mjs enable --profile team --create
  node teamctl.mjs verify --profile team
  node teamctl.mjs start  --profile team -- --no-open --port 8080

The same file runs on Linux, macOS and Windows; teamctl.sh and teamctl.ps1 are
thin wrappers for shells that prefer them.
`

class CliError extends Error {}

function fail(message) {
  throw new CliError(message)
}

function parseArgs(argv) {
  const first = argv[0]
  const opts = {
    command: first && !first.startsWith('-') ? first : 'help',
    profile: DEFAULT_PROFILE,
    dshHome: process.env.DSH_HOME && process.env.DSH_HOME.trim() !== '' ? resolve(process.env.DSH_HOME) : join(homedir(), '.dsh'),
    create: false,
    template: DEFAULT_TEMPLATE,
    json: false,
    passthrough: [],
  }
  const start = first && !first.startsWith('-') ? 1 : 0
  for (let i = start; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') {
      opts.passthrough = argv.slice(i + 1)
      break
    } else if (arg === '--profile') {
      opts.profile = argv[++i] ?? fail('--profile needs a value')
    } else if (arg.startsWith('--profile=')) {
      opts.profile = arg.slice('--profile='.length)
    } else if (arg === '--dsh-home') {
      opts.dshHome = resolve(argv[++i] ?? fail('--dsh-home needs a value'))
    } else if (arg.startsWith('--dsh-home=')) {
      opts.dshHome = resolve(arg.slice('--dsh-home='.length))
    } else if (arg === '--create') {
      opts.create = true
    } else if (arg === '--template') {
      opts.template = argv[++i] ?? fail('--template needs a value')
    } else if (arg.startsWith('--template=')) {
      opts.template = arg.slice('--template='.length)
    } else if (arg === '--json') {
      opts.json = true
    } else if (arg === '--help' || arg === '-h') {
      opts.command = 'help'
    } else {
      fail(`unknown argument ${JSON.stringify(arg)}; pass DSH app arguments after --`)
    }
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(opts.profile)) {
    fail(`invalid profile name ${JSON.stringify(opts.profile)} (letters, digits, dot, underscore and dash only)`)
  }
  return opts
}

function profileDir(opts) {
  return join(opts.dshHome, 'profiles', opts.profile)
}

function manifestPath(opts) {
  return join(profileDir(opts), 'package.json')
}

function dshBin() {
  return process.env.DSH_BIN && process.env.DSH_BIN.trim() !== '' ? process.env.DSH_BIN : 'dsh'
}

function runDsh(opts, args, { capture = true } = {}) {
  const env = { ...process.env, DSH_HOME: opts.dshHome }
  const result = spawnSync(dshBin(), args, {
    env,
    encoding: capture ? 'utf8' : undefined,
    shell: process.platform === 'win32',
    stdio: capture ? 'pipe' : 'inherit',
  })
  if (result.error) {
    fail(`cannot run "${dshBin()}": ${result.error.message}. Put dsh on PATH or set DSH_BIN.`)
  }
  return result
}

function readManifest(opts) {
  const path = manifestPath(opts)
  let raw
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    fail(`cannot read profile manifest ${path}: ${error.message}. Run \`node teamctl.mjs enable --profile ${opts.profile} --create\` first.`)
  }
  let manifest
  try {
    manifest = JSON.parse(raw)
  } catch (error) {
    fail(`profile manifest ${path} is not valid JSON: ${error.message}`)
  }
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    fail(`profile manifest ${path} must hold a JSON object`)
  }
  if (manifest.dsh === undefined) manifest.dsh = {}
  if (manifest.dsh === null || typeof manifest.dsh !== 'object' || Array.isArray(manifest.dsh)) {
    fail(`profile manifest ${path} has a non-object "dsh" field`)
  }
  if (manifest.dsh.profile === undefined) manifest.dsh.profile = {}
  if (manifest.dsh.profile === null || typeof manifest.dsh.profile !== 'object' || Array.isArray(manifest.dsh.profile)) {
    fail(`profile manifest ${path} has a non-object "dsh.profile" field`)
  }
  if (manifest.dsh.profile.bundles === undefined) manifest.dsh.profile.bundles = []
  if (!Array.isArray(manifest.dsh.profile.bundles) || manifest.dsh.profile.bundles.some((value) => typeof value !== 'string')) {
    fail(`profile manifest ${path} has a non-string-array "dsh.profile.bundles" field`)
  }
  return { manifest, raw }
}

function writeManifest(opts, manifest) {
  const path = manifestPath(opts)
  const text = `${JSON.stringify(manifest, undefined, 2)}\n`
  const temporary = `${path}.teamctl-tmp`
  writeFileSync(temporary, text, 'utf8')
  renameSync(temporary, path)
}

function ensureProfile(opts) {
  if (existsSync(manifestPath(opts))) return
  if (!opts.create) {
    fail(`profile ${JSON.stringify(opts.profile)} does not exist under ${opts.dshHome}/profiles. Pass --create to initialize it from the "${opts.template}" template, or name an existing profile.`)
  }
  const result = runDsh(opts, ['--profile', opts.profile, '--from-default-profile', opts.template, '--dump-config'])
  if (result.status !== 0) {
    fail(`could not create profile ${JSON.stringify(opts.profile)} from template ${JSON.stringify(opts.template)}:\n${(result.stderr || result.stdout || '').trim()}`)
  }
  if (!existsSync(manifestPath(opts))) {
    fail(`dsh reported success but ${manifestPath(opts)} is missing`)
  }
}

function parseEntries(dump) {
  const entries = new Map()
  for (const block of dump.split(/\n(?=- id: )/)) {
    const id = block.match(/^- id:\s*(\S+)/m)?.[1]
    if (id === undefined) continue
    if (!entries.has(id)) entries.set(id, block)
  }
  return entries
}

function entryPackage(block) {
  return block.match(/^\s*name:\s*['"]?([^'"\n]+)['"]?\s*$/m)?.[1]?.trim()
}

function teamReport(opts) {
  const report = {
    ok: false,
    profile: opts.profile,
    dshHome: opts.dshHome,
    dshVersion: undefined,
    rows: [],
    durableStorage: false,
    legacyTools: [],
    warnings: [],
    problems: [],
  }

  if (!existsSync(manifestPath(opts))) {
    report.problems.push(`profile ${JSON.stringify(opts.profile)} does not exist under ${opts.dshHome}/profiles`)
    return report
  }

  const version = runDsh(opts, ['--version'])
  if (version.status === 0) report.dshVersion = (version.stdout || '').trim()

  const dump = runDsh(opts, ['--profile', opts.profile, '--dump-config'])
  if (dump.status !== 0) {
    report.problems.push(`dsh --profile ${opts.profile} --dump-config failed: ${(dump.stderr || dump.stdout || '').trim()}`)
    return report
  }
  const entries = parseEntries(dump.stdout)

  for (const [id, packageName] of Object.entries(TEAM_PACKAGES)) {
    const block = entries.get(id)
    if (block === undefined) {
      report.problems.push(`missing composed row ${JSON.stringify(id)} (${packageName})`)
    } else if (entryPackage(block) !== packageName) {
      report.problems.push(`row ${JSON.stringify(id)} names ${JSON.stringify(entryPackage(block) ?? 'nothing')}, expected ${JSON.stringify(packageName)}`)
    } else {
      report.rows.push(id)
    }
  }

  if (entries.has(DURABLE_STORAGE)) report.durableStorage = true
  else report.problems.push(`missing ${JSON.stringify(DURABLE_STORAGE)}; Agent Teams needs durable session storage`)

  for (const id of LEGACY_TOOLS) {
    const block = entries.get(id)
    if (block === undefined) continue
    if (/^\s+disabled:\s*true\s*$/m.test(block)) report.legacyTools.push(id)
    else report.warnings.push(`legacy tool row ${JSON.stringify(id)} is still enabled; the Team bundle normally disables it to avoid a duplicate tool name`)
  }

  report.ok = report.problems.length === 0
  return report
}

function note(opts, message) {
  if (opts.json) console.error(message)
  else console.log(message)
}

function printReport(report, json) {
  if (json) {
    process.stdout.write(`${JSON.stringify(report, undefined, 2)}\n`)
    return
  }
  if (report.ok) {
    console.log(`PASS  profile ${JSON.stringify(report.profile)} composes Agent Teams`)
  } else {
    console.log(`FAIL  profile ${JSON.stringify(report.profile)} is not Agent-Teams capable`)
  }
  console.log(`  dsh: ${report.dshVersion ?? 'unknown'}`)
  console.log(`  home: ${report.dshHome}`)
  console.log(`  team rows: ${report.rows.length ? report.rows.join(', ') : '(none)'}`)
  console.log(`  durable session storage: ${report.durableStorage ? 'yes' : 'no'}`)
  if (report.legacyTools.length) console.log(`  legacy subagent tools disabled: ${report.legacyTools.join(', ')}`)
  for (const warning of report.warnings) console.log(`  note: ${warning}`)
  for (const problem of report.problems) console.log(`  problem: ${problem}`)
}

function enable(opts) {
  ensureProfile(opts)
  const { manifest, raw } = readManifest(opts)
  const bundles = manifest.dsh.profile.bundles
  if (bundles.includes(BUNDLE)) {
    note(opts, `profile ${JSON.stringify(opts.profile)} already lists ${BUNDLE}; verifying instead.`)
    const report = teamReport(opts)
    printReport(report, opts.json)
    if (!report.ok) fail(`verification failed; fix the problems above`)
    return report
  }

  const backup = `${manifestPath(opts)}.before-team`
  if (!existsSync(backup)) copyFileSync(manifestPath(opts), backup)
  bundles.push(BUNDLE)
  writeManifest(opts, manifest)
  note(opts, `added ${BUNDLE} to profile ${JSON.stringify(opts.profile)} (backup: ${backup})`)

  const report = teamReport(opts)
  if (!report.ok) {
    writeFileSync(manifestPath(opts), raw, 'utf8')
    printReport(report, opts.json)
    fail(`the composed profile did not become Agent-Teams capable, so the manifest change was rolled back`)
  }
  printReport(report, opts.json)
  note(opts, `\nRestart every running dsh process that uses this profile, then start it with:\n  node ${join(HERE, 'teamctl.mjs')} start --profile ${opts.profile}`)
  note(opts, `If you enabled an already-running Web/QQ profile, restart that process; the bundle is loaded at startup.`)
  return report
}

function disable(opts) {
  const { manifest } = readManifest(opts)
  const bundles = manifest.dsh.profile.bundles
  const index = bundles.indexOf(BUNDLE)
  if (index === -1) {
    note(opts, `profile ${JSON.stringify(opts.profile)} does not list ${BUNDLE}; nothing to remove.`)
    if (opts.json) process.stdout.write(`${JSON.stringify({ ok: true, profile: opts.profile, changed: false, bundles })}\n`)
    return
  }
  const backup = `${manifestPath(opts)}.before-team`
  if (!existsSync(backup)) copyFileSync(manifestPath(opts), backup)
  bundles.splice(index, 1)
  writeManifest(opts, manifest)
  note(opts, `removed ${BUNDLE} from profile ${JSON.stringify(opts.profile)} (backup: ${backup})`)
  note(opts, `Restart the profile to drop the Team rows. Session logs and Team history are left untouched.`)
  if (opts.json) process.stdout.write(`${JSON.stringify({ ok: true, profile: opts.profile, changed: true, bundles })}\n`)
}

function start(opts) {
  const report = teamReport(opts)
  printReport(report, false)
  if (!report.ok) {
    fail(`cannot start profile ${JSON.stringify(opts.profile)} until the problems above are fixed; run \`node teamctl.mjs enable --profile ${opts.profile}\``)
  }
  const args = ['--profile', opts.profile, ...opts.passthrough]
  console.log(`\nstarting: ${dshBin()} ${args.map((value) => JSON.stringify(value)).join(' ')}`)
  const child = spawn(dshBin(), args, {
    env: { ...process.env, DSH_HOME: opts.dshHome },
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  child.on('error', (error) => {
    console.error(`teamctl: cannot start dsh: ${error.message}`)
    process.exit(1)
  })
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => child.kill(signal))
  }
  child.on('exit', (code, signal) => {
    if (signal !== null) process.exit(1)
    process.exit(code ?? 0)
  })
}

function brief() {
  const lead = readFileSync(join(HERE, 'lead-brief.md'), 'utf8').trim()
  const worker = readFileSync(join(HERE, 'worker-brief.md'), 'utf8').trim()
  if (!lead.includes('{{worker-brief}}')) fail(`lead-brief.md is missing its {{worker-brief}} placeholder`)
  console.log(lead.replace('{{worker-brief}}', worker))
  console.log('')
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  switch (opts.command) {
    case 'help':
      process.stdout.write(USAGE)
      return
    case 'enable':
      enable(opts)
      return
    case 'disable':
      disable(opts)
      return
    case 'verify':
    case 'status': {
      const report = teamReport(opts)
      printReport(report, opts.json)
      if (!report.ok) process.exitCode = 1
      return
    }
    case 'start':
      start(opts)
      return
    case 'brief':
      brief()
      return
    default:
      fail(`unknown command ${JSON.stringify(opts.command)}; run \`node teamctl.mjs help\``)
  }
}

try {
  main()
} catch (error) {
  if (error instanceof CliError) {
    console.error(`teamctl: ${error.message}`)
    process.exit(1)
  }
  throw error
}
