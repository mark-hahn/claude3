# Quota readings, lost sign-ins and the Models pane

Read this before changing `server/quota.ts`, the quota part of `claude-stats/server.mjs`,
`src/components/Settings.vue` or `src/modelsWatch.ts`.

- The account's one quota history and the poll lease live on claude-stats, shared by all three
  backends; the local fallback files are `~/.claude3/quota-*.json`. The lease spaces readings 4.5
  minutes apart (`quotaFreshMs`). Every backend asks `due` every 30s and reads when the lease
  allows, so the graphs stay within about 5 minutes with no pane open (srv covers the nights).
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
  has no such field. `modelAliases` reads the alias table out of the CLI binary's minified
  JavaScript (`server/cliAliases.ts`); a binary with no such table makes the action throw.
- `modelsChanged` skips a host that didn't answer, whose token-limits read failed, or whose
  aliases couldn't be read. Without that the gear lights red with nothing visibly changed.
