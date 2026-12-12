<script setup lang="ts">
// The Rules pane, in the column the Snips use: the rules catalogue, every rule the AI follows on the
// three hosts (shared/types.ts Rule), kept on the stats server and reached through the tab's backend
// (`rules`, `ruleSave`, `ruleDelete`; they are host actions, so any backend will do). Each rule is
// saved when a field of it changes. Apply has every backend write its host's generated rule files
// from the reviewed rules (server/rules.ts).
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from "vue";
import { HOSTS, type HostName, type Tab } from "../../shared/config.ts";
import { RULE_LEVEL_NAMES, RULE_LEVELS, type Rule } from "../../shared/types.ts";
import { postHost } from "../api.ts";
import { ruleSources, ruleSpan } from "../ruleSource.ts";
import { ask, say } from "../say.ts";

const props = defineProps<{ tab: Tab }>();

const hosts = Object.keys(HOSTS) as HostName[];
// Every project on every host, from App: what a rule can be scoped to.
const allTabs = inject<Ref<Tab[]>>("allTabs", ref([]));
const keyOf = (tab: Tab): string => `${tab.host}:${tab.id}`;
const nameOf = (key: string): string => {
  const tab = allTabs.value.find((one) => keyOf(one) === key);
  return tab ? `${tab.label} (${tab.host})` : key;
};

const rules = ref<Rule[]>([]);
const loaded = ref(false);
// Why the catalogue can't be read or a rule saved; empty while all is well.
const note = ref("");
const list = ref<HTMLElement>();
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

// The filters. A project's filter shows every rule that project is under, its hosts' included.
const fHost = ref<HostName | "">("");
const fProject = ref("");
const fLevel = ref("");
const fUnreviewed = ref(false);
const fText = ref("");
function covers(rule: Rule, host: string, project: string): boolean {
  if (project) return rule.projects.includes(project) || (!rule.projects.length && (!rule.hosts.length || rule.hosts.includes(project.split(":")[0] as HostName)));
  if (!host) return true;
  return rule.projects.length ? rule.projects.some((key) => key.startsWith(`${host}:`)) : !rule.hosts.length || rule.hosts.includes(host as HostName);
}
// The rules on show are picked when a filter changes or the list does, not as a rule is edited: a
// rule ticked Reviewed under "Not reviewed" stays where it is instead of moving the next one under the mouse.
const visible = ref(new Set<string>());
function refilter(): void {
  const find = fText.value.trim().toLowerCase();
  visible.value = new Set(rules.value.filter((rule) => covers(rule, fHost.value, fProject.value)
    && (!fLevel.value || rule.level === fLevel.value)
    && (!fUnreviewed.value || !rule.reviewed)
    && (!find || `${rule.text}\n${rule.why}\n${rule.source}`.toLowerCase().includes(find))).map((rule) => rule.id));
}
watch([fHost, fProject, fLevel, fUnreviewed, fText], refilter);
const shown = computed(() => rules.value.filter((rule) => visible.value.has(rule.id)));
const counts = computed(() => `${rules.value.length} rules, ${shown.value.length} shown, ${rules.value.filter((rule) => !rule.reviewed).length} not reviewed`);

function scopeText(rule: Rule): string {
  if (rule.projects.length) return rule.projects.map(nameOf).join(", ");
  return rule.hosts.length ? `every project on ${rule.hosts.join(", ")}` : "every project on every host";
}
// The rule whose scope is open for editing.
const scopeOf = ref("");
function toggleHost(rule: Rule, host: HostName): void {
  rule.hosts = hosts.filter((one) => (one === host ? !rule.hosts.includes(one) : rule.hosts.includes(one)));
  save(rule);
}
function toggleProject(rule: Rule, key: string): void {
  rule.projects = rule.projects.includes(key) ? rule.projects.filter((one) => one !== key) : [...rule.projects, key];
  save(rule);
}

async function load(): Promise<void> {
  try {
    rules.value = (await postHost<{ rules: Rule[] }>(props.tab.host, "rules", {})).rules;
    loaded.value = true;
    note.value = "";
    refilter();
  } catch (error) {
    note.value = `The rules couldn't be read: ${messageOf(error)}`;
  }
}

// Saves go one at a time, in the order asked, and Apply waits for the last. A rule typed in but not
// yet saved (a text box saves when it is left) is in `unsaved`, for a pane closed with the cursor in it.
let saving: Promise<void> = Promise.resolve();
const unsaved = new Set<Rule>();
function save(rule: Rule): void {
  unsaved.delete(rule);
  saving = saving.then(async () => {
    try {
      Object.assign(rule, (await postHost<{ rule: Rule }>(props.tab.host, "ruleSave", { rule })).rule);
      note.value = "";
    } catch (error) {
      note.value = `Not saved: ${messageOf(error)}`;
    }
  });
}

async function add(): Promise<void> {
  // Scoped as the filters are, so the new rule is among those on show; else to this tab's project.
  const projects = fProject.value ? [fProject.value] : !fHost.value && props.tab.id ? [keyOf(props.tab)] : [];
  const rule = { text: "", level: fLevel.value || "ask", hosts: fHost.value && !fProject.value ? [fHost.value] : [], projects, why: "", source: "added in the Rules pane", reviewed: false, by: "user" };
  try {
    const added = (await postHost<{ rule: Rule }>(props.tab.host, "ruleSave", { rule })).rule;
    rules.value.push(added);
    visible.value = new Set([...visible.value, added.id]);
    await nextTick();
    const card = list.value?.querySelector<HTMLElement>(`[data-rule="${added.id}"]`);
    card?.scrollIntoView({ block: "center" });
    card?.querySelector("textarea")?.focus();
  } catch (error) {
    note.value = `Not added: ${messageOf(error)}`;
  }
}

async function remove(rule: Rule): Promise<void> {
  if (!(await ask(`Delete this rule?\n\n${rule.text}`))) return;
  unsaved.delete(rule);
  try {
    await saving;
    await postHost(props.tab.host, "ruleDelete", { id: rule.id });
    rules.value = rules.value.filter((one) => one !== rule);
  } catch (error) {
    note.value = `Not deleted: ${messageOf(error)}`;
  }
}

// The Ctx dialog: each file the rule came from, read now from its own host, the rule's place in it marked.
interface CtxPart { title: string; before: string; hit: string; after: string; note: string }
const ctxDialog = ref<HTMLDialogElement>();
const ctxParts = ref<CtxPart[]>([]);
async function showCtx(rule: Rule): Promise<void> {
  ctxParts.value = await Promise.all(ruleSources(rule.source).map(async ({ host, path, line }): Promise<CtxPart> => {
    const part = { title: `${host}:${path}`, before: "", hit: "", after: "", note: "" };
    try {
      const { text } = await postHost<{ text?: string | null }>(host, "readFile", { path });
      if (typeof text !== "string") return { ...part, note: "It isn't a text file the page can show." };
      const span = ruleSpan(text, rule.text, line);
      if (!span) return { ...part, before: text, note: `The rule's words aren't in it, and it has no line ${line} now.` };
      const note = span.found ? "" : `The rule's words aren't in it as they are now, so the mark is on line ${line}, where the rule was when it was catalogued.`;
      return { ...part, before: text.slice(0, span.start), hit: text.slice(span.start, span.end), after: text.slice(span.end), note };
    } catch (error) {
      return { ...part, note: `It couldn't be read: ${messageOf(error)}` };
    }
  }));
  const dialog = ctxDialog.value;
  if (!dialog) return;
  dialog.showModal();
  await nextTick();
  // Each file scrolls in its own box, so every mark is centred and the dialog stays at its top.
  dialog.querySelectorAll("mark").forEach((mark) => {
    const pre = mark.parentElement!;
    pre.scrollTop = mark.offsetTop - (pre.clientHeight - mark.offsetHeight) / 2;
  });
}

const applying = ref(false);
async function apply(): Promise<void> {
  applying.value = true;
  // A text box saves when it is left, as a click on Apply leaves it; anything still unsaved goes first all the same.
  unsaved.forEach(save);
  await saving;
  const lines = await Promise.all(hosts.map(async (host) => {
    try {
      const done = await postHost<{ written: string[]; removed: string[]; warnings: string[] }>(host, "rulesApply", {});
      const did = [...done.written.map((file) => `  wrote ${file}`), ...done.removed.map((file) => `  removed ${file}`), ...done.warnings.map((warning) => `  Warning: ${warning}`)];
      return did.length ? `${host}:\n${did.join("\n")}` : `${host}: its files were already up to date.`;
    } catch (error) {
      return `${host}: failed. ${messageOf(error)}`;
    }
  }));
  applying.value = false;
  void say(`Only reviewed rules are written.\n\n${lines.join("\n\n")}`);
}

onMounted(load);
onBeforeUnmount(() => unsaved.forEach(save));
</script>

<template>
  <div class="rules">
    <div class="rules-head">
      <span class="rules-title">Rules</span>
      <span class="rules-counts">{{ loaded ? counts : "" }}</span>
      <button data-help="Rules add button" :disabled="!loaded" @click="add">Add rule</button>
      <button data-help="Rules apply button" :disabled="!loaded || applying" @click="apply">Apply</button>
    </div>
    <div class="rules-filters" data-help="Rules filters">
      <select v-model="fHost" aria-label="Host">
        <option value="">Every host</option>
        <option v-for="host in hosts" :key="host" :value="host">{{ host }}</option>
      </select>
      <select v-model="fProject" aria-label="Project">
        <option value="">Every project</option>
        <option v-for="tab in allTabs" :key="keyOf(tab)" :value="keyOf(tab)">{{ tab.label }} ({{ tab.host }})</option>
      </select>
      <select v-model="fLevel" aria-label="Level">
        <option value="">Every level</option>
        <option v-for="level in RULE_LEVELS" :key="level" :value="level">{{ RULE_LEVEL_NAMES[level] }}</option>
      </select>
      <label><input v-model="fUnreviewed" type="checkbox"> Not reviewed</label>
      <label class="rules-find">Find <input v-model="fText" class="rules-input"></label>
    </div>
    <div v-if="note" class="rules-note">{{ note }}</div>
    <div ref="list" class="rules-list">
      <div v-for="rule in shown" :key="rule.id" class="rule" :class="rule.level" :data-rule="rule.id">
        <div class="rule-row">
          <select v-model="rule.level" aria-label="Level" data-help="Rule level" @change="save(rule)">
            <option v-for="level in RULE_LEVELS" :key="level" :value="level">{{ RULE_LEVEL_NAMES[level] }}</option>
          </select>
          <label data-help="Rule reviewed"><input v-model="rule.reviewed" type="checkbox" @change="save(rule)"> Reviewed</label>
          <button class="rule-scope" data-help="Rule scope" @click="scopeOf = scopeOf === rule.id ? '' : rule.id">{{ scopeText(rule) }}</button>
          <button data-help="Rule ctx button" :disabled="!ruleSources(rule.source).length" @click="showCtx(rule)">Ctx</button>
          <button data-help="Rule delete button" @click="remove(rule)">Delete</button>
        </div>
        <div v-if="scopeOf === rule.id" class="rule-scope-edit" data-help="Rule scope">
          <div class="rule-ticks">Every project on <label v-for="host in hosts" :key="host"><input type="checkbox" :checked="rule.hosts.includes(host)" :disabled="rule.projects.length > 0" @change="toggleHost(rule, host)"> {{ host }}</label> (none ticked is all three)</div>
          <div class="rule-ticks">Or only <label v-for="tab in allTabs" :key="keyOf(tab)"><input type="checkbox" :checked="rule.projects.includes(keyOf(tab))" @change="toggleProject(rule, keyOf(tab))"> {{ tab.label }} ({{ tab.host }})</label></div>
        </div>
        <textarea v-model="rule.text" class="rules-input" aria-label="Rule" data-help="Rule text" @input="unsaved.add(rule)" @change="save(rule)"></textarea>
        <label class="rule-why">Why <input v-model="rule.why" class="rules-input" data-help="Rule why" @input="unsaved.add(rule)" @change="save(rule)"></label>
        <div class="rule-source">From {{ rule.source || "nowhere noted" }}, by {{ rule.by || "nobody noted" }}, {{ rule.date }}</div>
      </div>
    </div>
    <dialog ref="ctxDialog" closedby="any" class="rules-ctx">
      <div class="rules-ctx-parts">
        <div v-for="part in ctxParts" :key="part.title">
          <div class="rules-ctx-title">{{ part.title }}</div>
          <div v-if="part.note">{{ part.note }}</div>
          <pre v-if="part.before || part.hit">{{ part.before }}<mark>{{ part.hit }}</mark>{{ part.after }}</pre>
        </div>
      </div>
      <form method="dialog" data-help="Rule ctx dialog"><button autofocus>OK</button></form>
    </dialog>
  </div>
</template>

<style scoped>
.rules { min-height: 0; display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; background: var(--page); }
.rules-head, .rules-filters, .rule-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
.rules-title { font-weight: 600; }
.rules-counts { flex: 1; }
.rules-find, .rule-why { display: flex; align-items: center; gap: 6px; }
.rules-find { flex: 1; min-width: 12ch; }
.rules-input { flex: 1; min-width: 0; width: 100%; padding: 4px 8px; border: 1px solid var(--border); border-radius: 6px; background: #fff; color: var(--ink); font: inherit; }
.rules-note { background: #fbd9d9; border: 1px solid #e4a7a7; border-radius: 8px; padding: 4px 8px; }
.rules-list { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }
/* A rule's level is the colour of its left edge. */
.rule { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border: 1px solid var(--border); border-left: 5px solid #000; border-radius: 8px; background: var(--surface); }
.rule.never { border-left-color: #c62828; }
.rule.ask { border-left-color: #e08a00; }
.rule.tell { border-left-color: #2457d6; }
.rule.silent { border-left-color: #2e7d32; }
.rule.always { border-left-color: #6a1b9a; }
.rule-scope { flex: 1; min-width: 0; text-align: left; overflow-wrap: anywhere; }
.rule-scope-edit { display: flex; flex-direction: column; gap: 4px; padding: 6px 8px; border: 1px solid var(--border); border-radius: 6px; }
.rule-ticks { display: flex; flex-wrap: wrap; gap: 2px 12px; }
.rule textarea { field-sizing: content; min-height: 2.2em; resize: vertical; }
.rule-source { overflow-wrap: anywhere; }
.rules-ctx[open] { display: flex; flex-direction: column; gap: 10px; width: min(1100px, 90vw); max-height: 85vh; padding: 12px 16px; border: 1px solid #000; border-radius: 8px; color: #000; font-size: 14px; }
.rules-ctx-parts { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; }
.rules-ctx-title { font-size: 15px; font-weight: 700; overflow-wrap: anywhere; }
.rules-ctx pre { position: relative; max-height: 60vh; overflow: auto; margin: 4px 0 0; padding: 6px 8px; border: 1px solid var(--border); border-radius: 6px; white-space: pre-wrap; font: 14px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; user-select: text; }
.rules-ctx mark { background: #ffe066; color: #000; }
.rules-ctx form { text-align: right; }
</style>
