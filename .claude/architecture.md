# claude3 architecture

A browser page of tabs, one per project. The claude CLI runs headless (`-p`, stream-json) under
one backend per host: wsl, win and srv (hahnca.com). The page runs from `./run` (vite, hot
update, port 5310) in Edge on the laptop and talks to each backend directly. Much is ported from
the retired claude2 VS Code extension, hence "claude2's" in comments.

Area notes, read only when working there:
- `.claude/deploy.md`: `deploy`, `./run`, the Run button, the stamp rules that light R, and what
  starts each backend and vite at boot.
- `.claude/term.md`: the Term pane.
- `.claude/quota.md`: quota readings, lost sign-ins, the Models pane.

What each control does is in `src/tip-text.txt`, not here.

## Layout

- `shared/config.ts`: the `Tab` record, `FIRST_TABS`, each host's port, URL, bind address and
  names (`HOSTS`), `STATS_URL`, `ORIGINS`. Read by page and backends; the deploy copies it.
- `shared/types.ts`: sessions, turns, statuses, stream events, and the rules both sides share
  (`modelChoice`, `awaitingPlan`, `typedPrompt`, `quotaSpend`).
- `server/main.ts`: one backend, `node server/main.ts <wsl|win|srv>`, stdlib `http` only,
  endpoints and actions listed at its top: projects, sessions, the event stream, `runTurn`, git,
  `runScript` (`./run`), `deployNeeded`, `deployCheck`.
- `server/claudeCli.ts`: `ClaudeCliRunner` spawns the CLI and parses its stream into the response
  text; stop, follow-up, titles, commit messages, the model list; `childEnv`; transcript copy and
  cut for forks.
- `server/agy.ts`: Gemini turns (the footer's N). `AgyRunner` drives Google's Antigravity CLI over
  `agy acp` (JSON-RPC on stdio), a process per turn; also agy's model list, usage and `handoff`.
- Other server files: `files.ts` (Files actions, `POST /upload`), `logs.ts` (Tail),
  `term.ts` (Term ptys), `gitGraph.ts` (log graph, commit files, reword), `login.ts`
  (Re-Auth), `capture.ts` (screen shot), `quota.ts`, `tokenEconomizer.ts` (`~/.tokeneconomizer`
  summary), `stamp.ts` (deploy stamps), `contextStats.ts` (`ctx`, unused by page).
- `src/App.vue`: the tab strip, the list of every project, and the right column's toggles (Files,
  Log, Tail, Term, Snips, Settings: one column, its state per tab in `sides[id]`).
- `src/components/Project.vue`: one tab: its events, session list, sidebar, dividers, and the
  row's + / G / R buttons.
- `src/components/Pane.vue`: the conversation pane. History (bars and boxes) is built by script;
  the dock (prompt box, footer) is a template. Also the pre-send checks, the Run dialogs, pictures
  and files.
- Other components: `Tabs.vue`, `FolderPicker.vue`, `Files.vue` + `FileEditor.vue`, `Git.vue`
  (Git popup, commit review), `GitGraph.vue` (Log pane), `Tail.vue`, `Term.vue`, `Snips.vue`,
  `Settings.vue`, `ReAuth.vue`, `MdView.vue` (markdown laid over an editor).
- `src/api.ts`: `post` (a project's backend), `postHost` (a backend, no project needed), and the
  one event stream per backend (`connect`, `listen`).
- Other page files: `render.ts` (response text to box, markdown), `monaco.ts` (shared Monaco
  setup), `say.ts`, `tooltip.ts`, `keyHelp.ts` (middle-click and ? help), `pick.ts`,
  `wheelZoom.ts`, `modelsWatch.ts` (hourly models check).
- Checks: `*.check.mjs` (`src/render.check.mjs` covers most small page modules) and
  `claude-stats/test.mjs`, all run by `npm test`.
- `claude-stats/server.mjs`: the stats server on hahnca.com (port 7313, pm2 `claude-stats`, data
  in `~/.claude-stats/data.json`): the quota history and poll lease, and the Snips' texts. Plain
  node, imports nothing from the repo. `./deploy stats` deploys it alone under its own version,
  so changing it restarts no backend.
- `rig`: the headless test rig (`./rig up`, `./rig down`): a scratch copy with its own backend and
  vite on spare ports; details in its header comment.
- `skills/`: Claude Code skills that `deploy` copies into `~/.claude/skills` on all three hosts
  on every run (merged, never `--delete`). `skills/deployable/SKILL.md` restates `runScript`,
  `deployNeeded` and `deployCheck`: change it with them. `skills/phone-deploy/` is only carried.
- `public/manifest.webmanifest`: for the page installed as an Edge app. Edge reads it at install:
  after changing it, uninstall and reinstall the app.

## Main flows

- **Connect.** One `GET /events` per backend: `projects`, a `state` per project, then project
  events (`session`, `delta`, `removed`, `ceilings`, `returned`) and host ones (`auth`, `quota`,
  `modelPick`). A reconnect starts over with full state; a refused one is retried every 3s.
- **Projects.** The Tabs dialog posts create, rename, open or delete; the backend rewrites
  `~/.claude3/projects.json` and sends `projects` to every page. The page keeps no list of its
  own beyond a localStorage cache (`claude3.tabs`), so a backend that is down still shows its tabs.
- **A prompt.** Ctrl+Enter → Pane's pre-send checks (deploy setup, deploy warning, commit
  warning; `sending` lets one send through at a time) → `POST /api/prompt` → `submitPrompt` →
  `runTurn` stores the turn, names the session on its first prompt and runs the CLI. Text and
  status go out as `delta` every 80ms; the result settles the turn and posts `session`.
- **Sessions.** A session id is the CLI's session id. `--resume` or `--session-id` is picked by
  whether the transcript exists, and `/clear` swaps transcript files so the id stays. Fork copies
  the whole session and transcript under a new id, then cuts the original back to the chosen bar,
  transcript included (old file kept `.bak`).
- **Gemini.** An N turn goes to `AgyRunner`, not the CLI. agy keeps its own conversation, its id in
  `session.agyId` (`session/resume`; none starts one). Neither CLI sees the other's turns, so
  `handoff` puts the missed ones' prompts and final answers ahead of the prompt sent. `/clear`
  empties both sides. A fork has agy copy its conversation; agy can't cut one, so the original
  lets its id go when a Gemini turn is cut. `AgyUnavailable` (agy missing or signed out) returns
  the prompt like `CLI_MISSING`.
- **Pictures and files.** Cap asks a laptop backend (a srv tab asks wsl's). Unsent ones wait per
  session in IndexedDB. On send the tab's backend writes them under
  `~/.claude3/images|files/<session id>/` and appends a note per item to the prompt (`imageNote`,
  `fileNote`), which `typedPrompt` strips for display. Paste and drop check a file in the page (`pastedFile`) with a copy of `attachFile`'s size limit
  and kinds (`server/files.ts`): change both together.
- **Run and deploy.** R → `POST /api/run` → the project's `./run`; see `.claude/deploy.md`.
- **Re-Auth.** A turn whose error matches `AUTH_FAILED` sets its host's flag
  (`~/.claude3/auth-needed`, an `auth` event). If the API never started answering, the turn is
  dropped and the prompt goes back to the box (`returned`). Any host's flag raises Re-Auth in
  every tab; a sign-in or an answered turn clears it. A missing CLI (`CLI_MISSING`) returns the prompt
  the same way.
- **Storage.** Per host under `~/.claude3/`: `projects.json`, `sessions/<project path as a file
  name>.json` (written whole through a temp file), `windows.json`, `<host>.log`, `debug/`,
  `images/`, `files/`, `run-<tab>.*`. In the browser: drafts and view state in localStorage.

## Gotchas

Backends:

- Backends run the `.ts` files as they are (Node type stripping): `.ts` on every relative import,
  `import type` for types, no enums or parameter properties (`erasableSyntaxOnly` in
  `tsconfig.server.json`). Windows' node is 22.12 and still needs `--experimental-strip-types`.
- `npm run dev` does not type-check; `npx vue-tsc -b` (page and server) does. The wsl deploy runs
  it, so a type error anywhere fails the deploy.
- Every backend refuses a request whose Origin (when it sends one) isn't in `ORIGINS` or whose
  Host isn't one of the host's names, because it runs claude with `bypassPermissions`. A new page
  origin has to go in `ORIGINS`, and must be a localhost one: elsewhere the browser refuses
  notifications, and the turn-finished toast and beep stop with no error. Vite's ports are pinned
  with strictPort for the same reason (5173 is tv's).
- The CLI processes are children of the backend: restarting a backend cuts its running turns
  ("The backend stopped during this response."). `./run` restarts any backend whose server code
  changed; page-only changes never do.
- The page and backends change the stream format together. A page ahead of its backends shows
  every tab as "No answer" with POSTs still working, until the deploy.
- One event stream per backend, not per project: browsers allow about 6 connections per server,
  and closed projects stay mounted.
- Host actions (`folders`, `createProject`, `capture`, `snips`, quota, login, the file and term
  actions) are handled before `action`'s project lookup, so they work on a host with no projects
  and for a tab the host doesn't have. A Files tree or a terminal can be on another host than its
  tab (`treeHost`, roots kept as `<host>:<path>`). The Windows clipboard is on the laptop, so a
  srv tree asks wsl's backend (`clipHost`).
- Every CLI call goes through `childEnv`, which puts `~/.local/bin` first on PATH. Each host has
  only the native install there; an npm global one left no `claude` while it updated, or after a
  cut-off update. `-p` runs never update it, so backends run `claude update`. Every `agy` call goes
  through `agyEnv`, which sets `AGY_CLI_DISABLE_AUTO_UPDATE="true"` (must be `"true"`, not `"1"`):
  agy's 15-minute background updater spawns detached without `CREATE_NO_WINDOW` and flashes Windows
  Terminal on Windows 11, so backends run `agy update` in-process alongside `claude update` instead.
- Every backend git call sets `GIT_OPTIONAL_LOCKS=0`, so status polling never holds the index lock
  against a real `git add`. A project can be below its repo's top: status paths are from the top,
  so pathspecs are `:(top,literal)`.
- `server/logs.ts` asks `pm2 jlist` only when `~/.pm2/pm2.pid` exists, since jlist would start the
  daemon. pm2-logrotate truncates a log in place, which the Tail read answers as `reset`.

Projects and sessions:

- A project's `id` never changes and everything stored for it goes by the id: show `label`, key
  on `id`. The six first projects' ids are their old labels.
- A folder can be only one project (the sessions file is named by path; the backend refuses).
  Names are unique ignoring case, which only the page checks, since only it sees all three hosts.
- A project with a session running can't be closed or deleted. Deleting keeps its folder and the
  CLI's transcripts. Sessions moved to another project land in its trash marked `fromProject` and
  can't be restored or forked: their transcript didn't move, so they are never resumed.
- Empty sessions are scratch and get swept (`discard`), sparing one with unsent text or pictures
  (`Pane.drafted`). `open` never sweeps, or two pages on one project would sweep each other's card
  forever; `src/keepOpen.ts` queues it behind Clean and trash.
- Session objects are plain, not reactive, and mutated in place as text streams in. `version`
  tells Vue the shape changed, and a delta refills only the growing box (`Pane.applyDelta`).
- The answer mark goes at the run's last non-empty result text (`markAnswer`): each background
  task or Monitor event wakes the CLI for a turn of its own, and `claude3SystemPrompt` asks for a
  last message that stands alone.
- Run settings are fixed in `LIMITS` (`server/main.ts`). A run's model, effort and advisor come
  only from `modelChoice`, by the session's `model` (S, O, M, F, N in the footer). Of Claude's only
  the plain names `sonnet`, `opus` and `fable` run, and `effortArgs` refuses `max`. The Models table is for
  reference and picks nothing.
- Plan turns: a `-p` run has no ExitPlanMode tool, so the system prompt asks for the whole plan
  as the final message. Approval (`PLAN_APPROVED`) clears `planMode` in the same request.
  `canFollowUp` compares the permission mode, so a background-wait process from the other mode is
  never reused.

Page:

- A tab must never be hidden with `display:none` or `v-show`: the browser loses its scroll
  positions and the pane's ResizeObserver runs at 0x0. `.offstage` (`visibility:hidden`) keeps it
  laid out. A hidden Monaco is 0x0 too, rewraps and loses its scroll, so `MdView` lays over the
  editor instead of hiding it, and Snips restore their scroll when shown.
- A modal `<dialog>` opened in a hidden tab leaves the whole page inert with nothing to see: the
  Run dialogs open only on the tab on show.
- Whether the open box follows its bottom is remembered (`boxPinned`), never measured live: a
  resize rewraps the text before the observer runs. A ctrl-wheel size change resizes nothing, so
  a `claude3:pane-zoom` event makes every Pane resync.
- Pane history is built by script and gets no Vue scope attribute, so pane and sidebar styles are
  global, prefixed `.pane` / `.sidebar`. `FolderPicker` uses Tabs.vue's styles, unscoped for that.
- Each Project teleports its + / G / R buttons into App's `.project-buttons`, deferred, since the
  row isn't in the document at first mount.
- The grid gives the pane `1fr` and the right column `minmax(0, …)`, with the history
  `contain: inline-size`, so the column gives way instead of covering the footer.
- Vue runs a `flush: "post"` watcher on a prop before that update's `v-show` hook, so what is
  being shown can't take focus yet: `focusPrompt` awaits `nextTick`.
- Chromium hands focus back after a mouse-closed `<dialog>` without the caret; `src/main.ts`
  blurs and refocuses on every dialog's close. It also makes Enter in any modal dialog press the
  `autofocus` or only button (window capture, ahead of Pane's Enter).
- Modal `<dialog>`s carry `closedby="any"` (all but Page error). A non-modal one (the Git popup's
  review) must not: there it closes on any click outside. The Files info dialog closes its gray by hand
  (`grayDown`/`grayClick`), because the release that ends the long press lands on the gray.
- No browser dialogs: `say(text)` and `ask(text, cancelFirst?)` in `src/say.ts`. Uncaught errors get a "Page error" dialog
  from `src/main.ts`, each message once per page load.
- Page-wide keys (Ctrl-B, Ctrl-S, Ctrl-G, the Ctrl-Alt keys) and every middle-button event are
  window-capture listeners, ahead of Monaco and xterm. File paste and drop are capture-phase too:
  Monaco never sees a file drag.
- Monaco's `addCommand` keys, theme, `addKeybindingRules` and `mouseWheelZoom` are page-wide, and
  every tab has its own editors. So editor keys are `addAction`s, the Files editor uses the
  `claude2` theme and stays out of the user's key rules by its `stockEditor` context key, and
  wheel zoom is `addWheelZoom` per editor (`src/wheelZoom.ts` for the panes that aren't Monaco).
- A tab mounts one `Snips` per kind (global, project), never one swapped between the two, so a
  pending save can't land in the other's text.
- Display-rule exceptions, at the user's asking: ctrl-wheel size has no limits; Term header
  11.2px, tooltip 12px; Monaco's and the terminal's stock greys; a disabled button is its enabled
  look under a 50% white overlay.
