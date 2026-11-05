# AGENTS.md — Dotfiles (Chezmoi)

> Instructions for AI agents working in this chezmoi dotfiles repository.

## Repository Overview

Chezmoi-managed dotfiles for macOS. Supports **personal** and **work** profiles via Go templating. Personal secrets and SSH agent/signing use 1Password; work machines must use Keeper for secrets and Secretive for SSH instead of 1Password.

## Version Control

This repo uses **Jujutsu (jj)**, not Git. Use `jj` commands for all VCS operations.

Always commit and push directly to `main` in this repository. Do not create feature branches, topic bookmarks, PR branches, or temporary push bookmarks here unless the user explicitly overrides this instruction.

## Key Files & Structure

```
.chezmoi.toml.tmpl          # Chezmoi config — profile selection and password-manager hook
.chezmoiexternal.toml       # External deps (zinit)
.chezmoiignore.tmpl         # Files to skip (conditional on profile)
.chezmoiscripts/            # Run scripts triggered by chezmoi apply
  run_once_before_*         # Bootstrap (Homebrew, 1Password for personal, Self Service reminders for work Keeper/Secretive)
  run_onchange_after_10-*   # Package install (Brewfile; Keeper-backed on work)
  run_after_11-*            # Always update private work-scripts HEAD and reconcile packaged Pi skills
  run_onchange_after_30-*   # Kubernetes setup
  run_onchange_after_90-*   # macOS defaults, vim, mise, wireguard (personal only)
  run_onchange_after_91-*   # macOS apps, dock, energy (personal only), finder, input, screen

dot_Brewfile.tmpl           # Homebrew packages (templated per profile)
dot_zshrc.tmpl              # Zsh config (zinit, spaceship prompt)
dot_zsh/aliases.zsh.tmpl    # Shell aliases
dot_jjconfig.toml.tmpl      # Jujutsu VCS config
dot_wezterm.lua.tmpl        # WezTerm terminal config
dot_config/git/config.tmpl  # Git config
dot_config/mise/config.toml.tmpl  # mise (language version manager)
private_dot_ssh/private_config.tmpl # SSH config (0600 file / 0700 dir; personal 1Password agent, work Secretive agent)
dot_pi/agent/              # Pi coding agent config (extensions, skills, settings)

alfred/                     # Alfred preferences (not applied to target, in .chezmoiignore)
istat/                      # iStat Menus config (not applied)
rectangle/                  # Rectangle Pro config (not applied)
```

## Templating

Files ending in `.tmpl` use Go templates. Available variables:

- `{{ .profile }}` — `"personal"` or `"work"`
- `{{ .work }}` / `{{ .personal }}` — boolean flags
- `{{ .email }}` — email address
- `{{ .full_name }}` — `"Adam Petrovic"`
- Personal profile can use 1Password references via `onepasswordRead` template function
- Work profile must not call `onepasswordRead`/`onepasswordDocument`; use Keeper (`keeper`, `keeperDataFields`, `keeperFindPassword`) or skip until migrated

## Work Profile Integrations

### Private work Pi skills

Private skills must never be copied into this public repository or represented by individual `symlink_*` source entries. Delivery is:

1. Work profile installs `adampetrovic/tap/work-scripts` from `HEAD`.
2. The private formula packages all skill directories under `$(brew --prefix work-scripts)/share/work-scripts/pi-skills` and installs `bin/sync-pi-skills`.
3. `.chezmoiscripts/run_after_11-update-work-scripts.sh.tmpl` fetches/upgrades HEAD and invokes the packaged reconciler.
4. The reconciler links packaged skills into `~/.pi/agent/skills`, tracks owned links in `${XDG_STATE_HOME:-$HOME/.local/state}/chezmoi/work-pi-skills.manifest`, prunes only unchanged owned links, and preserves unrelated/personal skills.
5. Packaged pi-workflows (`share/work-scripts/pi-workflows`: `*.workflow.ts` plus `lib/`) are copied, not linked, into `~/.pi/agent/workflows`, because pi-workflows ignores symlinked workflow files. Copies are hash-tracked in `work-pi-workflows.manifest` in the same state directory; a copy edited in place is kept and no longer updated. The workflow engine itself is the public `npm:@osolmaz/pi-workflows` package in `dot_pi/agent/modify_settings.json`, and its `piw` viewer is pinned to the same version in `dot_config/mise/config.toml.tmpl`. Pi does not install its host packages into `~/.pi/agent/npm`, but the pi-workflows runner is a separate Node process that imports them, so `dot_pi/agent/node_modules/@earendil-works/` links `pi-coding-agent` and `pi-tui` from the Homebrew pi install (Node finds them by walking up from `~/.pi/agent/npm`).

The checked-in workflows (`explore-loop`, `delivery-plan`, `plan-implement-loop`, `review-ready` and `lib/personal.ts`, under `dot_pi/agent/workflows/`) and `ReviewReadyReview` agent are shared by both profiles. Chezmoi manages only its checked-in files; work-scripts may install work-specific workflows alongside them at runtime. Keep filenames distinct between the two sources, including files under `lib/`. Do not use `exact_` directories or directory-wide cleanup: unmanaged workflows and runtime state must survive chezmoi apply. Private work workflows stay in work-scripts, never in this public repository. `tests/personal-workflows.test.mjs` checks both profiles and coexistence; it is never deployed.

`review-ready` checks an existing local change: start it with `{task: "intent of the change", change: "@", maxRounds: 3}` (optional `context`; `change` defaults to the current change). It verifies local synthetic checks and affected flows, requests a fresh `ReviewReadyReview` subagent each round, and delegates only in-scope important fixes to `Implement`. `maxRounds` is 1–8 review rounds, allowing at most `maxRounds - 1` fix passes. Blocked evidence, scope drift, unresolved risks or no progress stop at a human handoff. It never pushes, merges, publishes or posts PR comments. Its five-dimension categorical risk rubric is local, not Warp's weighted algorithm; content and isolation evidence remain agent attestations, and external agent definitions are not source-hash pinned.

Run only the work-skills update with:

```bash
chezmoi apply --source-path .chezmoiscripts/run_after_11-update-work-scripts.sh.tmpl
```

The private work-scripts and Homebrew tap repositories use Git; preserve unrelated working-tree changes in either repository. This public chezmoi repository uses Jujutsu.

### Work sudo automation

`.chezmoitemplates/work-sudo.sh` provides two paths:

- A shell `sudo` wrapper using `sudo -S` for sudo commands in macOS configuration scripts.
- An Expect wrapper for repeated nested sudo prompts from Homebrew cask installers.

The password is piped to Expect over stdin rather than exported in its environment. Do not replace this with sudo timestamp keepalive logic on work; corporate policy makes the cache unavailable. Personal sudo behavior remains 1Password-backed and unchanged.

## Common Commands

```bash
chezmoi apply              # Apply all dotfiles to $HOME
chezmoi apply --dry-run --verbose ~/.jjconfig.toml  # Preview one managed target verbosely
chezmoi apply --verbose ~/.jjconfig.toml            # Apply one managed target verbosely
chezmoi diff               # Preview changes before applying
chezmoi add <file>         # Add a new file to chezmoi
chezmoi re-add <file>      # Re-add a changed file
chezmoi edit <file>        # Edit a managed file
chezmoi managed            # List all managed files
```

## Important Rules

1. **Profile-aware edits**: When editing `.tmpl` files, preserve Go template syntax and conditionals.
2. **Run scripts**: Scripts in `.chezmoiscripts/` execute during `chezmoi apply`. `run_onchange_` scripts re-run when their content changes — edit carefully.
3. **Don't delete files**: A previous incident wiped 203 files from this repo. Always use targeted edits, never bulk operations on the source directory.
4. **Test before pushing without leaking secrets**: Prefer `jj diff --stat`, `jjc hunks`, shell syntax checks, and profile rendering with mock password-manager commands. For an isolated managed-file change, preview it with `chezmoi apply --dry-run --verbose <target-path>`, then apply only that target with `chezmoi apply --verbose <target-path>`; use the destination path (for example, `~/.jjconfig.toml`), not the chezmoi source name. Do not run or share unrestricted `chezmoi diff` output because work run scripts contain rendered Keeper secrets. If destination comparison is necessary, exclude scripts and inspect output locally: `chezmoi diff --exclude=scripts`.
5. **Password manager dependency**: The pre-hook (`.install-password-manager.sh`) installs 1Password for personal profiles only. Work Keeper Password Manager, Keeper Commander CLI, and Secretive installation is handled via work Self Service, not Homebrew; the hook only warns if they are missing. Do not add active work-profile `onepasswordRead` or `onepasswordDocument` calls.
6. **SSH agent split**: Personal profile keeps 1Password SSH agent/signing. Work profile uses Secretive's socket (`~/Library/Containers/com.maxgoedjen.Secretive.SecretAgent/Data/socket.ssh`) for SSH auth; do not reintroduce 1Password agent paths into active work templates.

## Review Checklist

Used by the generic `Review` subagent (and humans) when reviewing changes here, in addition to the rules above:

- Go template syntax stays valid and both profiles render: `.profile` / `.work` / `.personal` branches are balanced and each branch is correct. Check with `chezmoi execute-template --override-data '{"profile":"work","work":true,"personal":false}' < file.tmpl`, rendering only a slice when the template reads secrets.
- Work profile must not call `onepasswordRead` / `onepasswordDocument`, reference 1Password SSH agent paths, or reintroduce 1Password for work. Work uses Keeper (secrets) and Secretive (SSH). Personal keeps its 1Password behaviour unchanged.
- No secrets, tokens or rendered Keeper output committed or echoed. Never run unrestricted `chezmoi diff` or `chezmoi apply --verbose` as a reviewer; rendered non-script templates (e.g. mise config) also contain secrets.
- Private work skills are never copied into this public repo or added as per-skill `symlink_*` entries.
- `run_onchange_` scripts: edits re-trigger them on every machine, so flag unintended re-runs; scripts must be idempotent and pass a shell syntax check.
- Source naming/attributes (`dot_`, `private_`, `executable_`, `symlink_`, `.tmpl`) and modes are correct (SSH: 0600 file / 0700 dir); `.chezmoiignore.tmpl` and `.chezmoiexternal.toml` stay consistent with added/removed files.
- No bulk or recursive operations on the source directory, and no unexpected deletions (a past incident wiped 203 files).
- Commit/push directly to `main`; no feature branches or bookmarks.
