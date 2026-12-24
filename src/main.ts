import { createApp } from 'vue'
import './style.css'
import App from './App.vue'
import './tooltip.ts'
import { openWeb } from './api.ts'

// Chromium gives focus back after a <dialog> closed with the mouse, but not the text box's caret,
// so typing goes nowhere until focus really leaves and returns. Capture: close doesn't bubble.
document.addEventListener('close', () => {
  const box = document.activeElement
  if (box instanceof HTMLTextAreaElement) {
    box.blur()
    box.focus()
  }
}, true)

// Enter in a modal dialog presses its default button (the autofocus one, else its only button)
// unless focus is on something that takes Enter itself. A click on a dialog's text leaves focus on
// the body, where Pane's Enter would act on the blocks behind it. Window capture, ahead of Pane's.
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
  const dialog = [...document.querySelectorAll<HTMLDialogElement>('dialog:modal')].at(-1)
  if (!dialog || (event.target as HTMLElement).closest?.('button, input, textarea, select, a[href], [contenteditable]')) return
  event.preventDefault()
  event.stopImmediatePropagation()
  const buttons = dialog.querySelectorAll('button')
  const button = dialog.querySelector<HTMLButtonElement>('button[autofocus]') ?? (buttons.length === 1 ? buttons[0] : null)
  if (button && !button.disabled) button.click()
}, true)

// Every link on the page opens in the Windows default browser (Firefox), never in this page's own, by its click and its
// middle-click. Window capture, so what the link sits in (a box, a tool line) doesn't take the click as its own. An
// alt-click stays the copy, and a drag that selected text in the link opens nothing.
function openLink(event: MouseEvent): void {
  const link = (event.target as HTMLElement).closest?.<HTMLAnchorElement>('a[href^="http"]')
  if (!link || event.button > 1) return
  event.preventDefault()
  const selection = window.getSelection()
  if (event.altKey || (selection && !selection.isCollapsed && selection.containsNode(link, true))) return
  event.stopPropagation()
  openWeb(link.href)
}
window.addEventListener('click', openLink, true)
window.addEventListener('auxclick', openLink, true)

// Firefox refuses this outside a click. Asked again each page load until answered.
if (Notification.permission === 'default') {
  document.addEventListener('click', () => void Notification.requestPermission(), { capture: true, once: true })
}

// Errors nothing caught, Vue's and the page's own, in a dialog: the console alone goes unread.
// Each message once per page load, since a broken render throws again on every update.
// Errors without an error object are skipped: ResizeObserver's harmless loop notice is one.
const shown = new Set<string>()
function showError(error: unknown): void {
  const text = error instanceof Error ? error.message : String(error)
  if (shown.has(text)) return
  shown.add(text)
  const dlg = document.createElement('dialog')
  dlg.style.cssText = 'font-size:14px;max-width:600px;padding:16px;border:1px solid #888;border-radius:4px'
  dlg.innerHTML = `<p style="margin:0 0 10px;font-weight:bold">Page error</p>` +
    `<pre style="white-space:pre-wrap;word-break:break-word;user-select:text;margin:0 0 12px;font-size:14px">${text.replace(/&/g,'&amp;').replace(/</g,'&lt;')}</pre>` +
    `<p style="margin:0 0 12px;font-size:14px">If part of the page is missing, reload it.</p>` +
    `<button autofocus style="padding:3px 10px">OK</button>`
  dlg.querySelector('button')!.onclick = () => { dlg.close(); dlg.remove() }
  document.body.appendChild(dlg)
  dlg.showModal()
}
window.addEventListener('error', (event) => { if (event.error) showError(event.error) })
window.addEventListener('unhandledrejection', (event) => showError(event.reason))

const app = createApp(App)
// Replaces Vue's own logging, so it is logged here (and mirrored to vite-console.log).
app.config.errorHandler = (error, _instance, info) => {
  console.error(`Vue error in ${info}:`, error)
  showError(error)
}
app.mount('#app')
