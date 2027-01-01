// A project from nothing (the Tabs dialog's Create with no path): what Claude proposes for it, its folder
// in the host's apps folder, filled by scaffold.sh, and its GitHub repo. The page calls githubRepo on wsl
// whatever the project's host: srv has no gh. Every host's git reaches GitHub over ssh.
import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { stripVTControlCharacters } from "util";
import { HOSTS, type HostName } from "../shared/config.ts";
import { DEPLOY_SETUPS, DESCRIPTION_MAX, GITHUB_OWNER, nameProblem, NO_SCAFFOLD, oneLine, SCAFFOLDS, scaffoldHosts, type Proposal, type Visibility } from "../shared/newProject.ts";
import { SETUP_PROMPT } from "../shared/types.ts";
import { GIT_BASH } from "./term.ts";

// Under the five minutes a browser waits for an answer.
const LIMIT_S = 240;
const TIMED_OUT = 124;
// Forward slashes: on Windows Git Bash takes it too.
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "scaffold.sh").replaceAll("\\", "/");

function run(command: string, args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, windowsHide: true, maxBuffer: 20_000_000 }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      // npm's warnings can run to pages and bury the reason.
      const output = stripVTControlCharacters(`${stdout}\n${stderr}`).replace(/^npm (warn|notice).*\n?/gim, "").trim().slice(-3000) || error.message;
      reject(new Error(error.code === TIMED_OUT ? `Stopped after ${LIMIT_S / 60} minutes.\n${output}` : output));
    }).stdin?.end(); // no answers for a generator that asks
  });
}

// The new folder's path. A failed scaffold takes the folder with it, so the same name can be tried again.
export async function newFolder(hostName: HostName, appsFolder: string, name: string, scaffold: string): Promise<string> {
  const problem = nameProblem(name);
  if (problem) throw new Error(problem);
  if (!scaffoldHosts(scaffold).includes(hostName)) throw new Error(`${hostName} has no scaffold ${JSON.stringify(scaffold)}.`);
  const folder = path.join(appsFolder, name);
  // Not recursive, so it fails on a folder that is there: what the catch below removes was made here.
  await fs.promises.mkdir(folder).catch((error: NodeJS.ErrnoException) => {
    throw error.code === "EEXIST" ? new Error(`${folder} already exists on ${hostName}. To make it a project as it is, pick it with Path.`) : error;
  });
  try {
    await run(process.platform === "win32" ? GIT_BASH : "bash", ["-c", 'exec /usr/bin/timeout "$0" bash "$@"', String(LIMIT_S), SCRIPT, scaffold, name, GITHUB_OWNER], folder);
  } catch (error) {
    await fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 5 });
    throw new Error(`The scaffold ${scaffold} failed, so nothing was made.\n\n${error instanceof Error ? error.message : String(error)}`);
  }
  return folder;
}

// The prompt that sets up a new project's deploy, which has only the description to go on.
export function setupPrompt(scaffold: string, description: string): string {
  const holds = scaffold === NO_SCAFFOLD ? "an empty git repo" : `what its scaffold made (${SCAFFOLDS.flatMap(({ items }) => items).find((item) => item.id === scaffold)?.label ?? scaffold})`;
  return `${SETUP_PROMPT}\n\nThe project is new and holds only ${holds}. What it is going to be: ${oneLine(description)}\n\nSet up the deploy for what is there now. Don't start on the app itself.`;
}

// create makes the repo, empty, with that description; without it, an error when GitHub already has one of that name.
export async function githubRepo(name: string, create?: { visibility: Visibility; description: string }): Promise<void> {
  const problem = nameProblem(name);
  if (problem) throw new Error(problem);
  const repo = `${GITHUB_OWNER}/${name}`;
  if (create) {
    await run("gh", ["repo", "create", repo, create.visibility === "public" ? "--public" : "--private", `--description=${oneLine(create.description)}`], os.homedir());
    return;
  }
  const found = await run("gh", ["api", `repos/${repo}`, "-q", ".name"], os.homedir()).catch((error: Error) => {
    if (error.message.includes("HTTP 404")) return "";
    throw new Error(`Couldn't ask GitHub about ${repo}: ${error.message}`);
  });
  // A renamed repo still answers to its old name, which is free to use again.
  if (found.trim().toLowerCase() === name) throw new Error(`GitHub already has ${repo}. Pick another name.`);
}

// What Claude is told to choose from. The hosts as the user's projects use them, and the scaffolds with
// the hosts that can make each.
const PROPOSE_SYSTEM = `You set up new software projects for one developer. From a project's name and description you choose the computer it is developed on, the scaffold it starts from, whether its GitHub repo is private and when its deploy is set up, and you correct its description. The developer reviews every choice before anything is made.

Hosts:
- wsl: Linux (WSL) on the developer's Windows laptop. The normal choice. Web pages, Node servers, Alexa skills, browser and VS Code extensions, and Android apps (it has the Android SDK and reaches the phones). A project whose server part will run on hahnca.com still belongs here: its deploy copies that part over.
- win: Windows itself on the same laptop. Only for what has to run on Windows while it is being written: C#, AutoHotkey, or a desktop program that uses Windows itself. It has no Java or Android SDK.
- srv: hahnca.com, an always-on Linux server at home. Only when the code needs that server's own data, files or attached devices while it is being written.

Scaffolds, as "id: what it is (the only hosts that can make it)":
- ${NO_SCAFFOLD}: an empty folder. For scripts and anything no scaffold fits.
${SCAFFOLDS.flatMap(({ items }) => items).map((item) => `- ${item.id}: ${item.label}${item.hosts ? ` (${item.hosts.join(", ")})` : ""}`).join("\n")}

Choosing:
- Unless the description says otherwise, the developer uses Vue with TypeScript for pages, Node for servers and plain Java for Android and Android TV apps. Take the simplest scaffold that covers what is described, and server-web only when it needs both a page and a server.
- private, unless the description says others are to get or use the code.
- deploy is when Claude writes the project's ./run, the script behind a Run button that builds it and puts it where it is used: starts its dev server, copies it to a server, installs it on phones, publishes a skill. "now" when the scaffold makes something that can be run or installed. "later" when the project will need it but starts out as an empty folder. "never" only when there will be nothing to run or install, such as notes or documents.

Answer:
- description: the developer's own, with spelling, grammar and wording put right, in at most 2 short plain sentences and ${DESCRIPTION_MAX - 50} characters. Keep the meaning and add no features, technology or claims that aren't in it. It becomes the GitHub repo's description.
- why: for each choice, one plain sentence of at most 15 words.
- note: empty, unless the developer must know something these choices don't cover, such as a part no scaffold makes or a description too vague to choose from. Then at most 2 short sentences.`;

const text = { type: "string" };
const PROPOSE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["description", "host", "scaffold", "visibility", "deploy", "why", "note"],
  properties: {
    description: text,
    host: { enum: Object.keys(HOSTS) },
    scaffold: { enum: [NO_SCAFFOLD, ...SCAFFOLDS.flatMap(({ items }) => items.map((item) => item.id))] },
    visibility: { enum: ["private", "public"] },
    deploy: { enum: Object.keys(DEPLOY_SETUPS) },
    why: { type: "object", additionalProperties: false, required: ["host", "scaffold", "visibility", "deploy"], properties: { host: text, scaffold: text, visibility: text, deploy: text } },
    note: text,
  },
};

// Claude's choices for the dialog, which the user approves or changes. ask is the CLI's askJson.
export async function propose(ask: (system: string, prompt: string, schema: object) => Promise<unknown>, name: string, description: string): Promise<Proposal> {
  if (!description.trim()) throw new Error("A new project needs a description.");
  const answer = (await ask(PROPOSE_SYSTEM, `Project name: ${name}\n\nDescription:\n${description}`, PROPOSE_SCHEMA)) as Proposal;
  // The one thing the schema can't say.
  if (!scaffoldHosts(answer.scaffold).includes(answer.host)) {
    throw new Error(`Claude chose the scaffold ${answer.scaffold} on ${answer.host}, which can't make it. Press AI again, or choose yourself.`);
  }
  return { ...answer, description: oneLine(answer.description) };
}
