# scripts/team

Scripts for turning a DSH profile into an Agent Teams profile with a Lead and a
`worker` teammate. The design, scope and limitations are in
[`docs/team/README.md`](../../docs/team/README.md).

| File | Purpose |
|---|---|
| `teamctl.mjs` | Cross-platform CLI: `enable`, `disable`, `verify`, `start`, `brief`, `help` |
| `teamctl.sh` | Thin bash wrapper for Linux/macOS/WSL/Git Bash |
| `teamctl.ps1` | Thin Windows PowerShell wrapper |
| `lead-brief.md` | Instructions to paste into the Lead session |
| `worker-brief.md` | The worker's initial task and working contract |
| `selftest.sh` | Throwaway-home test of enable/verify/disable/start/brief |

## Quick start

```sh
node scripts/team/teamctl.mjs enable --profile team --create
node scripts/team/teamctl.mjs verify --profile team
node scripts/team/teamctl.mjs start  --profile team -- --no-open --port 8080
```

Then paste the output of:

```sh
node scripts/team/teamctl.mjs brief
```

into the first message of the Lead conversation. It contains the Lead rules and
the complete worker brief as the payload for `spawn_teammate`.

## Self-test

```sh
bash scripts/team/selftest.sh
```

It creates a temporary `DSH_HOME`, runs the full lifecycle there, and deletes it.
It never touches `$DSH_HOME` or an existing profile.

## What the script does to a profile

- Adds `@deepseek-ai/dsh-experimental-agent-team-profile` to
  `$DSH_HOME/profiles/<name>/package.json` under `dsh.profile.bundles`.
- Keeps one backup, `package.json.before-team`, beside the manifest.
- Verifies the composed profile with `dsh --profile <name> --dump-config`, and
  rolls the manifest back if the Team rows do not appear.
- Never edits a running process, session logs, or Team history. Restart the
  profile after enabling or disabling.

## Notes

- Agent Teams is an experimental DSH bundle. It requires durable session
  storage (`session-persistence-jsonl`, included by `dsh-base`).
- The bundle disables the legacy global subagent tools to avoid duplicate tool
  names. That is expected.
- The worker is a session, not a sandbox: same process, same cwd, same tools.
  Keep write scopes disjoint and review the final diff.
