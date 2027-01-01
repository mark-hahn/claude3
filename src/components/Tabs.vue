<script setup lang="ts">
// The tab row's Tabs button and its dialog: a new project (a folder picked with Path and a name; with no
// folder, one made from nothing) above the list of every project. Clicking a name shows its project, opening it if closed, dragging it moves it, holding it renames, ctrl-click
// deletes it for good. Each change goes to the project's backend and the new list comes back down
// the event stream, so the dialog always shows what the backend really did.
import { computed, ref } from "vue";
import { HOSTS, type HostName, type Tab } from "../../shared/config.ts";
import { DEPLOY_SETUPS, DESCRIPTION_MAX, GITHUB_OWNER, nameProblem, NO_SCAFFOLD, oneLine, SCAFFOLDS, scaffoldHosts, type DeploySetup, type Proposal, type Scaffold, type Visibility } from "../../shared/newProject.ts";
import { post, postHost } from "../api.ts";
import { say } from "../say.ts";
import { folderName, sameName, withSeparator } from "../tabList.ts";
import FolderPicker from "./FolderPicker.vue";

// Every project, in the order dragged here, which have their Git or Run button highlighted, open or closed, which have text waiting in a session's prompt box (the P on their line), and how many sessions each has running.
const props = defineProps<{ tabs: Tab[]; highlighted: Record<string, boolean>; prompted: Record<string, boolean>; busy: Record<string, number> }>();
const emit = defineEmits<{ show: [host: HostName, path: string]; closed: []; reorder: [ids: string[]] }>();

// A dragged card takes the place of each card it passes over, and the new order goes up at once,
// so the tab strip follows the drag. Where it is let go is where it stays.
const dragging = ref("");
function dragStart(tab: Tab, event: DragEvent): void {
  unpress();
  dragging.value = tab.id;
  event.dataTransfer!.effectAllowed = "move";
}
function dragOver(tab: Tab): void {
  if (!dragging.value || tab.id === dragging.value) return;
  const ids = props.tabs.map((entry) => entry.id);
  const to = ids.indexOf(tab.id);
  ids.splice(ids.indexOf(dragging.value), 1);
  ids.splice(to, 0, dragging.value);
  emit("reorder", ids);
}

const HOST_NAMES = Object.keys(HOSTS) as HostName[];
const button = ref<HTMLButtonElement>();
const dialog = ref<HTMLDialogElement>();
const picker = ref<InstanceType<typeof FolderPicker>>();
// The folder picked with Path and its host; pickHost is the host the picker is listing.
const host = ref<HostName>("wsl");
const path = ref("");
const pickHost = ref<HostName>("wsl");
const name = ref("");
// Typed by hand: a new folder no longer changes the name.
const edited = ref(false);
const creating = ref(false);
const error = ref("");
const editing = ref("");
const editName = ref("");

const due = computed(() => props.tabs.some((tab) => props.highlighted[tab.id]));
const running = computed(() => props.tabs.some((tab) => props.busy[tab.id]));
const canCreate = computed(() => !!name.value.trim() && !creating.value);

const messageOf = (problem: unknown): string => (problem instanceof Error ? problem.message : String(problem));
const taken = (label: string, except = ""): boolean => props.tabs.some((tab) => tab.id !== except && sameName(tab.label, label));

function setPath(folder: string): void {
  path.value = folder;
  if (!edited.value) name.value = folderName(folder);
}
// After a project is made: the name goes too, typed or not.
function clearPath(): void {
  edited.value = false;
  setPath("");
}
function listHost(on: HostName): void {
  pickHost.value = on;
  picker.value?.open(HOSTS[on].appsFolder, on);
}
function picked(folder: string): void {
  host.value = pickHost.value;
  setPath(folder);
}

// Which projects' own Snips hold any non-whitespace (the S on their line), asked of every project on
// each open; a failed read keeps its last answer and is named in snipNote.
const snipped = ref<Record<string, boolean>>({});
const snipNote = ref("");
async function loadSnipped(): Promise<void> {
  const failed: string[] = [];
  await Promise.all(props.tabs.map((tab) => post<{ text: string }>(tab, "projectSnips", {}).then(
    (reply) => (snipped.value[tab.id] = /\S/.test(reply.text)),
    () => void failed.push(`${tab.label} (${tab.host})`),
  )));
  snipNote.value = failed.length ? `The Snips couldn't be read for: ${failed.join(", ")}` : "";
}

function open(event?: MouseEvent): void {
  if (event?.ctrlKey) return openFlagged();
  void loadSnipped();
  error.value = "";
  // Upper left, just under the button.
  const { left, bottom } = button.value!.getBoundingClientRect();
  dialog.value!.style.margin = `${bottom + 4}px 0 0 ${left}px`;
  dialog.value!.showModal();
}

// Ctrl-click on the button: open every closed project with a red or green dot, no dialog.
function openFlagged(): void {
  const flagged = props.tabs.filter((tab) => !tab.open && (props.highlighted[tab.id] || props.busy[tab.id]));
  Promise.all(flagged.map((tab) => post(tab, "openProject", { open: true })))
    .catch((problem) => void say(messageOf(problem)))
    .finally(() => emit("closed"));
}

// The Files bar's Prj: the new-project fields filled in from a folder.
function openWith(onHost: HostName, folder: string): void {
  host.value = onHost;
  edited.value = false;
  setPath(folder);
  open();
}
defineExpose({ openWith });

function attempt(work: Promise<unknown>): void {
  error.value = "";
  work.catch((problem) => (error.value = messageOf(problem)));
}

async function create(): Promise<void> {
  const label = name.value.trim();
  if (!canCreate.value) return;
  error.value = taken(label) ? `There is already a project called ${label}.` : path.value ? "" : nameProblem(label);
  if (error.value) return;
  if (!path.value) return openNew(label);
  creating.value = true;
  try {
    await postHost(host.value, "createProject", { label, path: path.value });
    emit("show", host.value, path.value);
    clearPath();
  } catch (problem) {
    error.value = messageOf(problem);
  }
  creating.value = false;
}

// Create with no path: a project from nothing. Its dialog takes a description and has Claude (AI) choose the
// host, scaffold, visibility and deploy setup from it and put the description right; each choice starts out empty and can
// be changed or made by hand, and nothing is made before Create. The folder goes in the host's apps folder.
// Claude and the GitHub repo are wsl's to ask and make (srv has no gh), the repo last, so a scaffold that
// fails leaves none behind; the first call only makes sure its name is free.
const newDialog = ref<HTMLDialogElement>();
const newName = ref("");
const description = ref("");
// The user's own text while Claude's has taken its place, for Undo.
const ownText = ref("");
const newHost = ref<HostName | "">("");
const scaffold = ref("");
const visibility = ref<Visibility | "">("");
const deploy = ref<DeploySetup | "">("");
// Claude's reason for each choice, gone once the user changes that choice, and its note on what else matters.
const why = ref({ host: "", scaffold: "", visibility: "", deploy: "" });
const note = ref("");
const newError = ref("");
const asking = ref(false);
const newFolder = computed(() => (newHost.value ? withSeparator(HOSTS[newHost.value].appsFolder) + newName.value : ""));
const excess = computed(() => Math.max(0, oneLine(description.value).length - DESCRIPTION_MAX));
const canMake = computed(() => !!description.value.trim() && !excess.value && !!newHost.value && !!scaffold.value && !!visibility.value && !!deploy.value && !asking.value && !creating.value);
const scaffoldLabel = (item: Scaffold): string => (item.hosts ? `${item.label} - ${item.hosts.join(" or ")} only` : item.label);

// The same name again (closed by mistake) finds the dialog as it was left.
function openNew(label: string): void {
  if (newName.value !== label) {
    newName.value = label;
    description.value = ownText.value = note.value = "";
    newHost.value = scaffold.value = visibility.value = deploy.value = "";
    why.value = { host: "", scaffold: "", visibility: "", deploy: "" };
  }
  newError.value = "";
  newDialog.value!.showModal();
}

// An answer that comes after the dialog closed is dropped.
let askId = 0;
function stopAsking(): void {
  askId++;
  asking.value = false;
}
async function askClaude(): Promise<void> {
  if (asking.value || creating.value || !description.value.trim()) return;
  const id = ++askId;
  const sent = description.value;
  asking.value = true;
  newError.value = "";
  try {
    const proposal = await postHost<Proposal>("wsl", "proposeProject", { name: newName.value, description: sent });
    if (id !== askId) return;
    ownText.value = proposal.description === sent ? "" : sent;
    description.value = proposal.description;
    newHost.value = proposal.host;
    scaffold.value = proposal.scaffold;
    visibility.value = proposal.visibility;
    deploy.value = proposal.deploy;
    why.value = proposal.why;
    note.value = proposal.note;
  } catch (problem) {
    if (id !== askId) return;
    newError.value = messageOf(problem);
  }
  asking.value = false;
}
function undoText(): void {
  description.value = ownText.value;
  ownText.value = "";
}

// A host and a scaffold it can't make never stand together: the one just picked stays. A new host clears the
// scaffold; a new scaffold takes the first host that can make it.
function hostPicked(): void {
  why.value.host = "";
  if (newHost.value && scaffold.value && !scaffoldHosts(scaffold.value).includes(newHost.value)) scaffold.value = why.value.scaffold = "";
}
function scaffoldPicked(): void {
  why.value.scaffold = "";
  const hosts = scaffoldHosts(scaffold.value);
  if (newHost.value && !hosts.includes(newHost.value)) {
    newHost.value = hosts[0]!;
    why.value.host = "";
  }
}

async function createNew(): Promise<void> {
  if (!canMake.value) return;
  const [onHost, label] = [newHost.value as HostName, newName.value];
  const repo = { visibility: visibility.value, description: oneLine(description.value) };
  creating.value = true;
  try {
    await postHost("wsl", "githubRepo", { name: label });
    const { path: folder } = await postHost<{ path: string }>(onHost, "newProject", { label, scaffold: scaffold.value, deploy: deploy.value, description: repo.description });
    emit("show", onHost, folder);
    clearPath();
    await postHost("wsl", "githubRepo", { name: label, create: repo }).catch((problem) => {
      void say(`${label} was created, but its GitHub repo wasn't:\n${messageOf(problem)}\n\nThe project's git already points at it. To make it, run in a terminal on wsl or win:\ngh repo create ${GITHUB_OWNER}/${label} --${repo.visibility}`);
    });
    newDialog.value?.close();
    newName.value = "";
  } catch (problem) {
    // Not in the dialog: it may have been closed by now.
    void say(messageOf(problem));
  }
  creating.value = false;
}

// As on a session card: a long press renames, and the click that ends it does nothing else.
let pressTimer = 0;
let held = false;
function press(tab: Tab, event: PointerEvent): void {
  held = editing.value === tab.id;
  if (held || event.ctrlKey) return;
  window.clearTimeout(pressTimer);
  pressTimer = window.setTimeout(() => {
    held = true;
    editing.value = tab.id;
    editName.value = tab.label;
  }, 650);
}
const unpress = (): void => window.clearTimeout(pressTimer);

function clickName(tab: Tab, event: MouseEvent): void {
  if (held) return;
  if (event.ctrlKey) return remove(tab);
  attempt((tab.open ? Promise.resolve() : post(tab, "openProject", { open: true })).then(() => {
    emit("show", tab.host, tab.path);
    dialog.value?.close();
  }));
}

// Ctrl-click on a project: its own dialog, with the choice of another project to take its sessions.
const deleteDialog = ref<HTMLDialogElement>();
const deleting = ref<Tab>();
// The id of the project that receives the sessions; "" is None.
const receiver = ref("");
const deleteError = ref("");
const deleteBusy = ref(false);
const receivers = computed(() => props.tabs.filter((tab) => tab.id !== deleting.value?.id));
const chosen = computed(() => receivers.value.find((tab) => tab.id === receiver.value));
const deleteMessage = computed(() => {
  const tab = deleting.value;
  if (!tab) return "";
  const left = `This cannot be undone. The folder ${tab.path} will be left alone.`;
  return chosen.value
    ? `Clicking delete will permanently delete the project ${tab.label}. Its sessions will be moved to project ${chosen.value.label}. ${left}`
    : `Clicking delete will permanently delete the project ${tab.label} and all its sessions. ${left}`;
});

function remove(tab: Tab): void {
  deleting.value = tab;
  receiver.value = "";
  deleteError.value = "";
  deleteDialog.value!.showModal();
}

// The sessions go first and the project only after, so a refusal (a session running) or a failure
// loses nothing; a move tried again skips what already arrived. On another host the sessions and the
// bytes of their pictures and files come through here.
// ponytail: the project's unsent drafts and pictures stay in this browser, unreachable; clear them if storage ever fills.
async function confirmDelete(): Promise<void> {
  const tab = deleting.value;
  if (!tab || deleteBusy.value) return;
  const to = chosen.value;
  if (receiver.value && !to) {
    deleteError.value = "The project chosen to receive the sessions is gone. Choose another.";
    return;
  }
  deleteBusy.value = true;
  deleteError.value = "";
  try {
    if (to?.host === tab.host) {
      await post(tab, "moveSessions", { moveTo: to.id });
    } else if (to) {
      const { sessions, blobs } = await post<{ sessions: unknown; blobs: unknown }>(tab, "exportSessions", {});
      await post(to, "importSessions", { from: tab.label, sessions, blobs });
    }
    await post(tab, "deleteProject", {});
    deleteDialog.value?.close();
  } catch (problem) {
    deleteError.value = messageOf(problem);
  }
  deleteBusy.value = false;
}

function finishRename(tab: Tab, commit: boolean): void {
  if (editing.value !== tab.id) return;
  editing.value = "";
  const label = editName.value.trim();
  if (!commit || !label || label === tab.label) return;
  if (taken(label, tab.id)) error.value = `There is already a project called ${label}.`;
  else attempt(post(tab, "renameProject", { label }));
}
// The input is mounted by the rename that just started, so it takes focus as it appears.
const vFocus = { mounted: (el: HTMLInputElement) => (el.focus(), el.select()) };
</script>

<template>
  <button ref="button" class="tab tabs-toggle" :class="{ due: due && !running, running }" aria-label="Tabs" data-help="Tabs button" @click="open">
    <svg viewBox="0 0 20 16" width="20" height="16" aria-hidden="true"><path d="M1 14.5V6h18v8.5zM2 6V2.5h4.5V6M7.75 6V2.5h4.5V6M13.5 6V2.5H18V6" /></svg>
  </button>
  <dialog ref="dialog" class="tabs-pop tabs-manager" closedby="any" @close="emit('closed')">
    <section class="tabs-row">
      <button data-help="Tabs Path button" @click="listHost(host)">Path</button>
      <button class="tabs-close" data-help="Tabs Close button" @click="dialog?.close()">Close</button>
    </section>
    <div v-if="path" class="tabs-path">
      <span>{{ host }}: {{ path }}</span>
      <button data-help="Tabs Clr button" @click="setPath('')">Clr</button>
    </div>
    <section class="tabs-row">
      <input v-model="name" class="tabs-input" placeholder="Project name" aria-label="Project name" data-help="Tabs name box" spellcheck="false" @input="edited = !!($event.target as HTMLInputElement).value" @keydown.enter.prevent="create" />
      <button :disabled="!canCreate" data-help="Tabs Create button" @click="create">Create</button>
    </section>
    <div v-if="error" class="tabs-error">{{ error }}</div>
    <div v-if="snipNote" class="tabs-error">{{ snipNote }}</div>
    <section class="tabs-names tabs-cards" @dragover="dragging && $event.preventDefault()" @drop.prevent>
      <div
        v-for="tab in tabs"
        :key="tab.id"
        class="tabs-name tabs-card"
        :class="{ open: tab.open, dragged: dragging === tab.id }"
        :title="`${tab.host}: ${tab.path}`"
        role="button"
        data-help="Tabs project name"
        :draggable="editing !== tab.id"
        @dragstart="dragStart(tab, $event)"
        @dragover="dragOver(tab)"
        @dragend="dragging = ''"
        @pointerdown="press(tab, $event)"
        @pointerup="unpress"
        @pointercancel="unpress"
        @pointerleave="unpress"
        @click="clickName(tab, $event)"
      >
        <input
          v-if="editing === tab.id"
          v-model="editName"
          v-focus
          class="tabs-input"
          spellcheck="false"
          data-help="rename box"
          @pointerdown.stop
          @click.stop
          @keydown.enter.prevent="finishRename(tab, true)"
          @keydown.esc.prevent="finishRename(tab, false)"
          @blur="finishRename(tab, true)"
        />
        <template v-else><span class="tabs-label">{{ tab.label }}</span><span class="tab-dot" :class="{ due: !busy[tab.id], off: !busy[tab.id] && !highlighted[tab.id] }" :title="busy[tab.id] ? 'Responding' : highlighted[tab.id] ? 'Git or Run is highlighted' : undefined">&#x25CF;</span><span class="tabs-snip" :class="{ off: !snipped[tab.id] }" title="Its own Snips aren't empty">S</span><span class="tabs-snip" :class="{ off: !prompted[tab.id] }" title="Text is waiting in a session's prompt box">P</span><span class="tabs-host">{{ tab.host }}</span></template>
      </div>
    </section>
  </dialog>
  <dialog ref="deleteDialog" class="tabs-pop tabs-manager delete-pop" closedby="closerequest">
    <div>Click a project to receive sessions:</div>
    <section class="tabs-names">
      <div class="tabs-name" :class="{ picked: !receiver }" role="button" data-help="delete project target" @click="receiver = ''">None</div>
      <div v-for="tab in receivers" :key="tab.id" class="tabs-name" :class="{ picked: receiver === tab.id }" :title="`${tab.host}: ${tab.path}`" role="button" data-help="delete project target" @click="receiver = tab.id"><span class="tabs-host">{{ tab.host }}:</span>{{ tab.label }}</div>
    </section>
    <div>{{ deleteMessage }}</div>
    <div v-if="deleteError" class="tabs-error">{{ deleteError }}</div>
    <section class="tabs-row">
      <button :disabled="deleteBusy" data-help="delete project Delete button" @click="confirmDelete">Delete</button>
      <button autofocus data-help="delete project Cancel button" @click="deleteDialog?.close()">Cancel</button>
    </section>
  </dialog>
  <dialog ref="newDialog" class="tabs-pop tabs-manager new-pop" closedby="closerequest" @close="stopAsking">
    <div>New project <b>{{ newName }}</b>. Describe it and press AI: Claude corrects the text and makes the choices below. Change what you like, then press Create.</div>
    <textarea v-model="description" class="tabs-input new-description" rows="5" autofocus spellcheck="true" placeholder="Description (required)" aria-label="Description" data-help="new project description" :readonly="asking || creating" @keydown.ctrl.enter.prevent="askClaude"></textarea>
    <section class="tabs-row">
      <button :disabled="asking || creating || !description.trim()" data-help="new project AI button" @click="askClaude">{{ asking ? "AI…" : "AI" }}</button>
      <button :disabled="asking || creating || !ownText" data-help="new project Undo button" @click="undoText">Undo</button>
    </section>
    <div v-if="excess" class="tabs-error">The description is {{ excess }} characters over GitHub's {{ DESCRIPTION_MAX }}. Shorten it, or press AI.</div>
    <div v-if="newError" class="tabs-error">{{ newError }}</div>
    <div class="new-choices">
      <span>Host</span>
      <select v-model="newHost" aria-label="Host" :disabled="asking || creating" data-help="new project host" @change="hostPicked">
        <option value="" disabled hidden>not chosen</option>
        <option v-for="entry in HOST_NAMES" :key="entry">{{ entry }}</option>
      </select>
      <span v-if="why.host" class="new-why">{{ why.host }}</span>
      <span>Scaffold</span>
      <select v-model="scaffold" aria-label="Scaffold" :disabled="asking || creating" data-help="new project scaffold" @change="scaffoldPicked">
        <option value="" disabled hidden>not chosen</option>
        <option :value="NO_SCAFFOLD">none</option>
        <optgroup v-for="entry in SCAFFOLDS" :key="entry.group" :label="entry.group">
          <option v-for="item in entry.items" :key="item.id" :value="item.id">{{ scaffoldLabel(item) }}</option>
        </optgroup>
      </select>
      <span v-if="why.scaffold" class="new-why">{{ why.scaffold }}</span>
      <span>GitHub</span>
      <select v-model="visibility" aria-label="GitHub visibility" :disabled="asking || creating" data-help="new project visibility" @change="why.visibility = ''">
        <option value="" disabled hidden>not chosen</option>
        <option>private</option>
        <option>public</option>
      </select>
      <span v-if="why.visibility" class="new-why">{{ why.visibility }}</span>
      <span>Deploy setup (run)</span>
      <select v-model="deploy" aria-label="Deploy setup (run)" :disabled="asking || creating" data-help="new project deploy setup" @change="why.deploy = ''">
        <option value="" disabled hidden>not chosen</option>
        <option v-for="(text, when) in DEPLOY_SETUPS" :key="when" :value="when">{{ text }}</option>
      </select>
      <span v-if="why.deploy" class="new-why">{{ why.deploy }}</span>
    </div>
    <div v-if="note" class="new-note">{{ note }}</div>
    <div>Creates <template v-if="newFolder">{{ newHost }}:{{ newFolder }} and </template>github.com/{{ GITHUB_OWNER }}/{{ newName }}</div>
    <div v-if="creating">Creating it. This can take a minute or two.</div>
    <section class="tabs-row">
      <button :disabled="!canMake" data-help="new project Create button" @click="createNew">Create</button>
      <button data-help="new project Cancel button" @click="newDialog?.close()">{{ creating ? "Close" : "Cancel" }}</button>
    </section>
  </dialog>
  <FolderPicker ref="picker" :host="pickHost" @pick="picked">
    <select :value="pickHost" aria-label="Host" data-help="Tabs host" @change="listHost(($event.target as HTMLSelectElement).value as HostName)"><option v-for="entry in HOST_NAMES" :key="entry">{{ entry }}</option></select>
  </FolderPicker>
</template>

<!-- Not scoped: FolderPicker's dialog wears these too, wherever it is used. -->
<style>
/* With the row's 6px gap, twice the space the tabs have between them. */
.tabs-toggle { margin-right: 6px; color: #666; }
.tabs-toggle.due { background: #fbd9d9; border-color: #e4a7a7; }
.tabs-toggle.due:hover { background: linear-gradient(var(--wash), var(--wash)), #fbd9d9; }
.tabs-toggle.running { background: #e3f6e4; border-color: #a5d6a7; }
.tabs-toggle.running:hover { background: linear-gradient(var(--wash), var(--wash)), #e3f6e4; }
.tabs-toggle svg { display: block; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linejoin: round; }
.tabs-pop { width: min(322px, 92vw); max-height: 86vh; padding: 12px; border: 1px solid #000; border-radius: 8px; background: var(--surface); color: var(--ink); box-shadow: 0 4px 14px rgba(0, 0, 0, 0.2); }
.tabs-pop[open] { display: flex; flex-direction: column; gap: 10px; }
.tabs-pop::backdrop { background: rgba(0, 0, 0, 0.15); }
.tabs-picker { width: min(560px, 92vw); height: min(480px, 86vh); }
.tabs-row { display: flex; align-items: center; gap: 8px; flex: none; }
.tabs-path { display: flex; align-items: center; gap: 8px; flex: none; }
.tabs-path span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.tabs-close { margin-left: auto; }
.tabs-input { flex: 1; min-width: 0; width: 100%; padding: 4px 8px; border: 1px solid var(--border); border-radius: 6px; background: #fff; color: var(--ink); font: inherit; }
.tabs-input::placeholder { color: var(--ink); opacity: 1; }
.tabs-error { background: #fbd9d9; border: 1px solid #e4a7a7; border-radius: 6px; padding: 4px 8px; white-space: pre-wrap; overflow-wrap: anywhere; }
.tabs-names { overflow: auto; min-height: 0; padding-top: 10px; border-top: 1px solid var(--border); }
.tabs-row + .tabs-row, .tabs-path + .tabs-row { padding-top: 10px; border-top: 1px solid var(--border); }
.tabs-name { padding: 2px 6px; border-radius: 4px; cursor: pointer; user-select: none; }
.tabs-name:hover { background: var(--wash); }
.tabs-name.open { font-weight: 700; }
.delete-pop { width: min(440px, 92vw); }
.new-pop { width: min(560px, 92vw); overflow-wrap: anywhere; }
.new-description { flex: none; resize: vertical; }
/* A label and its selector per row, Claude's reason under the selector. */
.new-choices { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 6px 10px; }
.new-choices select { min-width: 0; }
.new-why { grid-column: 2; margin-bottom: 6px; }
.new-note { background: #fbf3c4; border: 1px solid var(--border); border-radius: 6px; padding: 4px 8px; }
.delete-pop .tabs-names { max-height: 40vh; }
.tabs-name.picked { background: #fbf3c4; }
/* A fixed width, wider than any host (bold too), so the names start at the same x. */
.tabs-host { display: inline-block; min-width: 3em; margin-right: 6px; color: #4da3e0; }
/* A project with no dot keeps the dot's room, so the S, P and host columns line up. */
.tabs-name .tab-dot.off { visibility: hidden; }
/* The S of a project whose own Snips aren't empty and the P of one with text in a session's prompt box; the others keep their room, so the hosts line up. Wide enough for a bold letter. */
.tabs-snip { display: inline-block; min-width: 1.1em; }
.tabs-snip.off { visibility: hidden; }
/* The Tabs dialog and its delete dialog: 15% over the page's 14px. FolderPicker's (Files and Term use it too) stays at 14px. */
.tabs-manager { font-size: 16.1px; }
/* The Tabs dialog's projects as one-line cards: the name at the left, then the dot, S, P and host at the right. */
.tabs-cards { display: flex; flex-direction: column; gap: 4px; }
.tabs-card { flex: none; display: flex; align-items: center; gap: 6px; padding: 4px 8px; border: 1px solid var(--border); border-radius: 6px; background: #fff; }
.tabs-card:hover { background: linear-gradient(var(--wash), var(--wash)), #fff; }
.tabs-card.dragged { background: #fbf3c4; }
.tabs-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 18px, the rule's top, rather than 15% over the tab strip's 16.8px. */
.tabs-pop .tabs-card .tab-dot { margin-right: 0; font-size: 18px; }
.tabs-card .tabs-host { min-width: 2.2em; margin-right: 0; text-align: right; }
.tabs-folders { flex: 1; min-height: 0; overflow: auto; }
.tabs-folder { display: block; width: 100%; min-height: 0; padding: 2px 6px; border: none; border-radius: 4px; background: transparent; text-align: left; }
/* Folders, apart from the files. A folder picker's files can't be picked, but stay solid black. */
.tabs-dir { font-weight: 700; }
.tabs-folder:disabled::after { content: none; }
</style>
