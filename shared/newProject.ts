// What a project made from nothing is (the Tabs dialog's Create with no path): its name, description,
// GitHub repo and the scaffolds it can start from. Each id is a case in server/scaffold.sh, which does the work.
import { HOSTS, type HostName } from "./config.ts";

export const GITHUB_OWNER = "mark-hahn";

export interface Scaffold {
  id: string;
  label: string;
  // The hosts it can be made on; absent is all of them.
  hosts?: HostName[];
}

export const NO_SCAFFOLD = "none";
export const SCAFFOLDS: { group: string; items: Scaffold[] }[] = [
  { group: "Web page", items: [
    { id: "vue-ts", label: "Vue + Vite, TypeScript" },
    { id: "vue", label: "Vue + Vite, JavaScript" },
    { id: "vue-router", label: "Vue + Vite + router, TypeScript" },
    { id: "react-ts", label: "React + Vite, TypeScript" },
    { id: "vanilla-ts", label: "Plain page + Vite, TypeScript" },
    { id: "next", label: "Next.js (React)" },
    { id: "nuxt", label: "Nuxt (Vue)" },
    { id: "svelte", label: "SvelteKit" },
    { id: "astro", label: "Astro" },
    // Its generator refuses win's Node, 22.12: it wants 22.22.3 or newer.
    { id: "angular", label: "Angular", hosts: ["wsl", "srv"] },
  ] },
  { group: "Server", items: [
    { id: "node", label: "Node, JavaScript (npm init)" },
    { id: "node-ts", label: "Node, TypeScript" },
    { id: "express", label: "Node + Express" },
    { id: "nest", label: "NestJS" },
    { id: "python", label: "Python" },
  ] },
  { group: "Several parts in one repo", items: [
    { id: "server-web", label: "Express server + Vue page (npm workspaces)" },
    { id: "turbo", label: "Turborepo" },
  ] },
  { group: "Phone and TV", items: [
    { id: "android-studio", label: "Android Studio, new project (Kotlin, Compose)" },
    { id: "android-java", label: "Android, plain Java (like alarms)", hosts: ["wsl", "srv"] },
    { id: "expo", label: "Expo (React Native)" },
  ] },
  { group: "Other", items: [
    { id: "electron", label: "Electron desktop app (Vue)" },
    { id: "csharp", label: "C# Windows app, one file (like winsnap)", hosts: ["win"] },
    { id: "alexa", label: "Alexa skill (Node, AWS Lambda)" },
    { id: "vscode", label: "VS Code extension" },
    { id: "browser-extension", label: "Browser extension (WXT, Vue)" },
  ] },
];

// The hosts a scaffold can be made on; none for an id that isn't one.
export function scaffoldHosts(id: string): HostName[] {
  const all = Object.keys(HOSTS) as HostName[];
  if (id === NO_SCAFFOLD) return all;
  const item = SCAFFOLDS.flatMap(({ items }) => items).find((entry) => entry.id === id);
  return item ? (item.hosts ?? all) : [];
}

export type Visibility = "private" | "public";
// When the project's ./run is set up: by Claude as soon as it is made, when a prompt asks for it, or never.
export const DEPLOY_SETUPS = { now: "now: Claude writes ./run", later: "later: ask me at a prompt", never: "never: nothing to deploy" };
export type DeploySetup = keyof typeof DEPLOY_SETUPS;

// Claude's proposal for a new project (the dialog's AI button): every choice, why it made each, the
// description put right, and a note when something else needs knowing.
export interface Proposal {
  description: string;
  host: HostName;
  scaffold: string;
  visibility: Visibility;
  deploy: DeploySetup;
  why: { host: string; scaffold: string; visibility: string; deploy: string };
  note: string;
}

// The most GitHub takes as a repo's description.
export const DESCRIPTION_MAX = 350;
// On one line, as GitHub wants it.
export const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

// Why a name can't be a new project's, or "". It is a folder on any OS, a GitHub repo and an npm
// package (no capitals) at once, and goes to a shell script.
export const nameProblem = (name: string): string =>
  /^[a-z]([a-z0-9._-]*[a-z0-9])?$/.test(name) ? "" : "A new project's name is also its folder and GitHub repo: lowercase letters, digits, - _ and . only, starting with a letter and ending with a letter or digit.";
