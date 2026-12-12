# claude3

Claude Code in a browser page: one tab per project, each a session sidebar and a conversation
pane, like the claude2 VS Code extension. The claude CLI runs under a small Node backend on each
host (WSL, Windows, hahnca.com); the hosts are in `shared/config.ts`, and each backend keeps its own projects, which the Tabs dialog manages.

- `./run`: deploy any backend not running the repo's server code, then the page with hot update at http://localhost:5310 (`npm run dev` is the page alone)
- `npm run build`: type-check page and server, build the page to `dist/`
- `npm test`: the renderer's self-check
- `./deploy [--if-stale] [wsl] [win] [srv]`: copy the backend to its hosts and (re)start it there
- `./deploy --build`: build the page and copy it to the wsl backend (http://localhost:7310), nothing else; `./run --build` does it before its deploy. Neither builds it otherwise

See `.claude/architecture.md` for how it fits together.
