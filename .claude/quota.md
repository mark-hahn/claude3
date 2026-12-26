# Quota readings, lost sign-ins and the Models pane

Read this before changing `server/quota.ts`, the quota part of `claude-stats/server.mjs`,
`src/components/Settings.vue` or `src/modelsWatch.ts`.

- The account's one quota history and the poll lease live on claude-stats, shared by all three
  backends; the local fallback files are `~/.claude3/quota-*.json`. The lease spaces readings 4.5
  minutes apart (`quotaFreshMs`). Every backend asks `due` every 30s and reads when the lease
  allows, so the graphs stay within about 5 minutes with no pane open (srv covers the nights).
- Gemini: each reading also asks this host's agy (`agy usage --json` and `agy -p "/credits" --output-format json`,
  `agyUsage` handed to `QuotaService`) for the Google plan's 5h and 7d Gemini windows and remaining
  Google One AI credits, kept as the row's `g5_*`, `g7_*` and `g_credits` fields (null where agy is
  missing or signed out; such a row is no change, `rowChanged`). They stay out of `state.windows`,
  which feeds the footers' spend warning. claude-stats keeps rows whole and needn't know the fields.
  Settings draws the windows as two more graphs and sums monthly drops in `g_credits` at $0.01/credit.
- New sessions start on the host's Default Model (the Models pane's list, `~/.claude3/default-model`,
  sent in `modelPick`; the pane sets all three hosts). With none, every reading `sendQuota` sends sets
  the model of each empty session whose button was never clicked (`repickModels`; `autoModel` in
  `shared/types.ts`): N when Gemini's worse 5h/7d pace score is below Claude's, else O. Setting the
  default repicks them too. While the pane's Auto-switch box is ticked (`autoDefault`,
  the file `~/.claude3/default-model-auto`; off without it) each backend also sets its own default when the Fable window's
  pace score (`fableSide`) changes sign between readings: F going under, O going over (`fableSwitch`). The
  last side is kept in `~/.claude3/fable-side`, box ticked or not, so neither a restart nor ticking it is a crossing. A click or the first prompt sets `modelFixed` and ends it.
- Other readers share the lease: finance's judge (`server/src/quota-gate.js` on srv) posts only
  its state. claude-stats makes a graph row from any posted state (`addReadingRow`), so every
  reading lands on the graphs whoever took it.
- The usage endpoint forgets a window's final value once it resets, so `armFinalReading` →
  `takeFinalReading` takes a reading 2 minutes before the soonest reset. A `final` claim passes
  the 4.5 minutes and a 429 pause. Each backend retries every 35s until one lands, so another
  backend takes over a failed call. The timer is rearmed by every reading and at the backend's
  start, since a deploy drops it.
- An expired token (8 hours) is refreshed by `probeQuotaRefresh`, a `claude -p quota` run that
  counts as done only once `.credentials.json` holds an unexpired token. A usage call made before
  the CLI wrote it is what drew the 429s.
- The CLI locks its token refresh across processes, so CLIs from anywhere may start together. The
  Windows CLI still signed out twice (cause unknown), so the `models` action lists models before
  `modelLimits`, and `sendQuota` raises Re-Auth when `quota.signedOut()`.
- For the next lost login: `watchCredentials` logs each change to `.credentials.json` (never the
  token) and raises Re-Auth at once when the file reads as signed out; every CLI run the backend
  starts logs
  `cli: <kind> started, pid ...`; on win every run keeps the CLI's debug log in
  `~/.claude3/cli-debug` for 7 days.
- Settings' quota parts are `v-show`n, never removed, since the script draws into them by id. The
  ids are looked up inside the pane's own root (`byId`), as there is one instance per tab.
- Models: token limits come from the Models API with the CLI's OAuth token, as the CLI's own list
  has no such field. The CLI's aliases (best, opusplan, the [1m] names) aren't shown: from 2.1.340
  its binary no longer holds their table as text.
- `modelsChanged` skips a host that didn't answer, or whose token-limits read failed. Without
  that the gear lights red with nothing visibly changed.
