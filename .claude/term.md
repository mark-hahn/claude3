# The Term pane

Read this before changing `server/term.ts` or `src/components/Term.vue`.

- The term actions are the host's, keyed by the tab's id and a slot 0 to 2, with the starting
  folder in every request, so any backend runs a shell for a tab it doesn't have.
- The backend keeps one pty per terminal and the raw output's last 1000 lines (at most 2M
  characters). A page with no shell id or another one, or one fallen behind the buffer, gets the
  whole of it to replay (`reset`), so closing the pane or reloading loses nothing.
- The page keeps the list of terminals in memory only, so a reload shows one. The others keep
  running unseen (on any host), and a later `+` in the same slot gets the old shell back in
  whatever folder it was in: `shellFor` reuses `<tab>#<slot>` and ignores the folder asked for.
- On win the shell is Git Bash on the ConPTY that node-pty bundles (`useConptyDll`), not Windows'
  own. Windows' own keeps a screen of its own and writes wrapped lines with absolute cursor moves,
  so after Clr the output landed on the bottom rows.
- The bundled ConPTY asks DA1 (`ESC[c`) at start and holds output up to 3s for the answer. `start`
  answers it and strips it from the buffer, or a page replaying it would type `1;2c` into bash.
- Clr has three parts that must agree: xterm's `clear()` on the page, `termClear` cutting the
  backend's buffer to its last line (plus the last OSC 7, for the header), and node-pty's
  `clear()`.
- The header's folder comes from OSC 7, which each prompt sends through `~/.claude3/term.bashrc`.
  That file sources `~/.bashrc` first and then appends to `PROMPT_COMMAND`, since `~/.bashrc`
  unsets it. Git Bash's sources `/etc/profile` first and sends `cygpath -w`'s path; it also holds
  the `p <command>` PowerShell macro.
- Keys go through `termSend` one request at a time, so they stay in order. Path's cd types Ctrl-E
  Ctrl-U first, clearing a half-typed line.
- `termClose` is sent only once the read on its way is answered: a read arriving after it would
  start the shell again.
- The idle time is counted by the backend as a span, not a time, so a reload keeps it.
- Ctrl-R and Ctrl-Shift-R stay the browser's, so bash's history search has no key. The page's own
  capture keys (Ctrl-B, Ctrl-S, Ctrl-G, Ctrl-Alt) still win.
- Timestamp colours are xterm decorations (`allowProposedApi`), each on its own marker, none on
  the alternate screen.
- node-pty is loaded with `require` inside a try, so a host without it runs everything but the
  terminal.
