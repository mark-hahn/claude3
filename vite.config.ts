import vue from '@vitejs/plugin-vue'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'

// Dev only: the page's console, uncaught errors included, mirrored to vite-console.log in the repo
// so Claude can read it. Emptied at each vite start, which keeps it to one run's worth.
function consoleToFile(): Plugin {
  const file = fileURLToPath(new URL('vite-console.log', import.meta.url))
  const client = `
    const send = (level, args) => navigator.sendBeacon('/__console', level + ' ' + args.map((arg) => {
      if (arg instanceof Error) return arg.stack || String(arg);
      if (typeof arg === 'string') return arg;
      try { return JSON.stringify(arg); } catch { return String(arg); }
    }).join(' '));
    for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
      const original = console[level];
      console[level] = (...args) => { original.apply(console, args); send(level, args); };
    }
    addEventListener('error', (event) => send('uncaught', [event.error ?? event.message]));
    addEventListener('unhandledrejection', (event) => send('unhandled', [event.reason]));`
  return {
    name: 'console-to-file',
    apply: 'serve',
    configureServer(server) {
      fs.writeFileSync(file, '')
      server.middlewares.use('/__console', (req, res) => {
        let body = ''
        req.setEncoding('utf8')
        req.on('data', (chunk: string) => (body += chunk))
        req.on('end', () => {
          fs.appendFileSync(file, `[${new Date().toLocaleTimeString('en-GB')}] ${body}\n`)
          res.end()
        })
      })
    },
    transformIndexHtml: () => [{ tag: 'script', children: client, injectTo: 'head-prepend' }],
  }
}

// Build only: dist/source.json, the repo files that went into the build with a hash of each. The
// wsl backend compares them with the repo each time it serves the built page (port 7310) and puts
// a warning in the page when one has changed since (stalePage in server/main.ts).
// ponytail: hashed after bundling, so a file saved during the build counts as built; public/ and
// this config aren't modules, so a change to them alone doesn't count.
function sourceList(): Plugin {
  const repo = fileURLToPath(new URL('.', import.meta.url))
  return {
    name: 'source-list',
    apply: 'build',
    generateBundle() {
      const files: Record<string, string> = {}
      for (const id of this.getModuleIds()) {
        const file = id.split('?')[0]
        if (!file.startsWith(repo) || file.includes('/node_modules/')) continue
        files[path.relative(repo, file)] = createHash('sha1').update(fs.readFileSync(file)).digest('hex')
      }
      this.emitFile({ type: 'asset', fileName: 'source.json', source: JSON.stringify({ repo, built: Date.now(), files }) })
    },
  }
}

// https://vite.dev/config/
// Fixed ports, strict: the backends accept requests only from these origins (shared/config.ts
// ORIGINS), and 5173 is already the tv client's.
export default defineConfig({
  plugins: [consoleToFile(), sourceList(), vue()],
  server: { port: 5310, strictPort: true },
  preview: { port: 4310, strictPort: true },
})
