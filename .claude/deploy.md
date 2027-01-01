# Deploy, ./run and the R button

Read this before changing `deploy`, `run`, `runScript`, `deployNeeded`, `deployCheck` or
`server/stamp.ts`, or when a backend or vite doesn't start. `skills/deployable/SKILL.md` restates
these rules for other projects: change it with them.

## deploy

- It runs `src/tipText.check.mjs` first and deploys nothing when that fails. Its `!!` lines under
  `!! src/tipText.check.mjs failed:` make the page's run-error dialog offer Fix it (`TIP_FAIL`).
- It copies `package.json server shared` and node-pty's runtime parts (`copy_pty`). The page is
  built only with `--build`, and only when the user asks: it builds and copies `dist` to the wsl
  backend, with no restart; `./deploy --build` alone does nothing else, and `./run --build` runs it
  before its own deploy. Otherwise the wsl backend keeps serving the
  old build at 7310 and puts a Stale page dialog in it when a file listed in `dist/source.json`
  (written by vite.config.ts's `sourceList`) has changed in the repo (`stalePage`). The Linux `pty.node` built here also runs on hahnca.com (glibc 2.39). On Windows
  they are copied only after the old backend is stopped, since it holds the DLLs.
- Each copy is stamped with a `version` file, the hash of `server/` and `shared/`, which the
  backend answers at `GET /version`. `--if-stale` redeploys only hosts that don't answer with the
  repo's hash.
- Before restarting a backend it asks it (`POST /api/busy`) for projects with a session running,
  less the repo's own folder, and refuses that host (`!!`, exit 1) when there is one, since the
  restart would cut those turns. Plain `./deploy` asks every host first and touches none; under
  `--if-stale` a busy host is skipped like a failed one. No override, ctrl-click included.
- A failed host leaves `.deployed` unstamped and makes `--if-stale`, and so `run`, exit 1. A run
  over named hosts (`./deploy wsl`) stamps only when `all_current` finds every host on this
  version. The stamp's time is set back to when the script started, so a file saved while it ran
  still counts as undeployed.
- It runs under `set -e`. `powershell.exe -Command` exits 1 whenever its last command left an
  error, even a silenced one, so such calls end with `; exit 0`. Its output goes through `tee`, so
  a caller's pipe vanishing can't fail an echo.
- The wsl backend's systemd PATH has no Windows folders, and the Run button runs `./deploy` under
  it, so `deploy` appends System32 and PowerShell's folder itself.
- R's ctrl-click sets FORCE_DEPLOY=1: `run` then calls `deploy` without `--if-stale` (every
  host), and `deploy` wraps rsync with `--ignore-times`.

## What keeps each part running

- wsl: systemd `claude3`. srv: pm2 `claude3`. win: the scheduled task "claude3 win backend" (at
  logon, not elevated, made by hand, since creating it needs an admin prompt). While the task
  exists `deploy` keeps the HKCU Run key's `claude3` value deleted, or the backend would start
  twice. The Run key is only the fallback: Windows starts Run-key programs a minute or more after
  logon.
- `deploy` starts the win backend through a shortcut (`start.lnk`: `conhost.exe --headless
  node.exe ...`) opened by `explorer.exe`, so it outlives the deploy, shows no window and is never
  elevated. Windows programs started under the wsl backend (the Run button, Claude's shell) run
  elevated, and a plain terminal gets Access Denied stopping a backend started that way.
  `runas /trustlevel:0x20000` does not drop the elevation. `conhost --headless` is undocumented.
- WSL stops a distro about 20s after the last `wsl.exe` attached to it exits, systemd services or
  not. The scheduled task "Start WSL Ubuntu at Logon" holds it open (`conhost.exe --headless
  wsl.exe -d Ubuntu -u root --exec sleep infinity`); changing it needs an elevated PowerShell.
- Both scheduled tasks are set to no delay and no time limit (`PT0S`). A task rebuilt with Task
  Scheduler's default 72-hour limit would kill the `sleep` after three days, and WSL, the wsl
  backend and vite would stop with nothing in the repo saying why.
- At boot vite comes from systemd `claude3-vite` (made by hand, not by `deploy`). It is
  `Restart=on-failure`, so RESTART_VITE's pkill is a clean stop it leaves alone.

## ./run and the Run button

- `run`: `deploy --if-stale`, then vite detached (`setsid nohup`, output in `vite.log`). A vite
  already running from this repo is left alone; RESTART_VITE=1 restarts it, which reloads the
  page. It exits 1 when a host failed or vite never came up.
- `runScript` runs a project's `./run` through `systemd-run` (`KillMode=process`) on wsl and srv,
  outside the backend's cgroup, so a `./run` that restarts the backend kills neither the script
  nor what it leaves running. On win it is `bash ./run` in Git Bash, since Windows can't start a
  script by its `#!` line.
- The page's request dies with a restarted backend, so the output and exit code go to
  `~/.claude3/run-<tab>.log` / `.status` and the page asks `runResult` once a second. On wsl and
  srv the script writes them itself, never through a pipe; on win the backend reads a pipe and
  writes them.
- One `./run` per project at a time (`run-<tab>.start` with no status file beside it). Each run
  has an id, so a request that never reached a backend can't show the previous run's result as
  its own.
- After 5 minutes coreutils' `timeout` stops the script and what it started, except what it
  detached with `setsid`; exit 124. Killing the spawned child stops nothing: it is only
  systemd-run's client, or Git Bash's launcher.

## The stamp: when R lights

- A project's `./deploy` (or `./run`) touches `.deployed` when it finishes. Any `git ls-files`
  file newer than it lights R and brings the deploy warning before a prompt. No script or no stamp
  means no warning.
- A script can write paths into the stamp, one git pathspec per line with `printf '%s\n'` (an
  `echo` fails `deployCheck`); then only those count. claude3's are
  `server shared claude-stats skills`, so docs and page-only edits never ask for a deploy.
- With no git repo, only the plain files the stamp names are checked.
- Also counted: a file the stamp names even if git ignores it; a tracked file gone since the
  deploy (`stampFiles`, `run-<tab>.files`); and, for a stamp that names paths, a file saved while
  the deploy ran (`stampTime` counts a stamp written during the Run button's `./run` from that
  run's start, or from a `== sources frozen <epoch ms>` line in its output).
- A newer file that still holds what was deployed doesn't count (`changedFiles`): `stampFiles`
  keeps a hash of each covered file in `run-<tab>.files` when it first sees a stamp. A file already
  newer by then gets none and counts until the next deploy, so a file the deploy itself rewrites
  under the stamped paths lights R until the next Run.
- After a `./run` that started later than the stamp (it failed, so never stamped) times alone
  count: it may have put an edit on some hosts that was undone since. A deploy that failed in a
  terminal isn't known, so an edit undone after one is missed.
- `Tab.deploySetup` (in `projects.json`): unset asks `deployCheck` before a prompt or a Run
  (a prompt in a folder with nothing but dot entries goes unasked); "started" asks it too, but lets
  prompts by while the setup session (`isSetup`) runs, and passing then doesn't make it "done";
  "done" is checked again before each `./run` and dropped when it no longer passes.
