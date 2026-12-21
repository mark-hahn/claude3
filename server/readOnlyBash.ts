// Q turns' Bash check. claudeCli.ts runs this file as a PreToolUse hook (`node readOnlyBash.ts --hook`)
// on a question-mode run: a Bash command passes only when every part of it is a program on the
// read-only list below, without its writing options, with output redirected nowhere but /dev/null and
// no substitution, subshell or variable assignment. Strict on purpose: a refusal costs Claude a retry,
// a miss costs a changed file. The hook fails closed: anything it can't read is refused.
// `node server/readOnlyBash.check.mjs` (part of `npm test`) checks it.

const PLAIN = new Set([
  "cat", "head", "tail", "ls", "wc", "grep", "egrep", "fgrep", "stat", "du", "df", "pwd", "echo", "printf",
  "which", "type", "basename", "dirname", "realpath", "readlink", "cut", "tr", "diff", "cmp", "comm", "jq",
  "nl", "column", "od", "hexdump", "md5sum", "sha1sum", "sha256sum", "true", "false", "test", "[", "seq",
  "tac", "rev", "fold", "paste", "join", "expand", "whoami", "id", "uname", "ps", "printenv", "cd", "free",
  "uptime", "lsof",
]);
const GIT_READS = new Set([
  "status", "log", "diff", "show", "blame", "annotate", "ls-files", "ls-tree", "rev-parse",
  "rev-list", "describe", "shortlog", "cat-file", "grep", "whatchanged", "show-ref", "merge-base", "name-rev",
  "for-each-ref", "count-objects", "check-ignore", "diff-tree", "diff-files", "diff-index", "cherry", "version",
]);
const GIT_BRANCH_FLAGS = new Set(["-a", "--all", "-r", "--remotes", "-v", "-vv", "--verbose", "--list", "-l", "--show-current", "--no-color"]);
const FIND_WRITES = new Set(["-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprint0", "-fprintf", "-fls"]);
// One sed command: an address or range, then p d q = and the like, or s/// and y/// with flags that
// neither write (w) nor run (e). Matched one command at a time, from where the last one ended.
const SED_ADDR = String.raw`(?:\d+(?:~\d+)?|\$|/(?:\\.|[^\\/\n])*/[IM]?)`;
const SED_CMD = new RegExp(String.raw`\s*(?:${SED_ADDR}(?:\s*,\s*(?:${SED_ADDR}|[+~]\d+))?)?\s*!?\s*(?:[pdqQ=nNPDhHgGxlz]\d*|s([^\\\n\w\s])(?:\\.|(?!\1)[^\\\n])*\1(?:\\.|(?!\1)[^\\\n])*\1[gpiImM\d]*|y([^\\\n\w\s])(?:\\.|(?!\2)[^\\\n])*\2(?:\\.|(?!\2)[^\\\n])*\2)\s*(?:[;\n]|$)`, "y");

// Long options GNU tools and git take abbreviated (--ou for --output): an option is refused when its
// name, before any =, starts one of these.
const abbreviates = (arg: string, names: string[]): boolean => {
  const name = /^--([^=]+)/.exec(arg)?.[1];
  return !!name && names.some((full) => full.startsWith(name));
};

// Why the command may not run in a Q turn, or null when it may. Globs aren't checked: a file already
// named like an option (-delete) could get into find, but nothing in a Q turn can make one.
export function refusal(command: string): string | null {
  const segments: string[][] = [[]];
  let word: string | null = null;
  // The word being read is a redirection's target: "out" must be /dev/null, "in" is dropped.
  let redirect: "" | "in" | "out" = "";
  let bad: string | null = null;
  const end = (): void => {
    if (word === null) return;
    if (redirect === "out" && word !== "/dev/null") bad ??= `output redirected to ${word}`;
    else if (!redirect) segments[segments.length - 1].push(word);
    word = null;
    redirect = "";
  };
  const split = (): void => {
    end();
    if (redirect) bad ??= "a redirection without a target";
    segments.push([]);
  };
  // The last character read was an unquoted, unescaped $, so a { after it is ${var}, not braces.
  let dollar = false;
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i];
    const next = command[i + 1];
    const afterDollar = dollar;
    dollar = false;
    if (c === "\\") {
      if (next !== "\n") word = (word ?? "") + (next ?? "");
      i += 1;
    } else if (c === "'") {
      const close = command.indexOf("'", i + 1);
      if (close < 0) return "an unclosed quote";
      word = (word ?? "") + command.slice(i + 1, close);
      i = close;
    } else if (c === '"') {
      let text = "";
      for (i += 1; i < command.length && command[i] !== '"'; i += 1) {
        if (command[i] === "`" || (command[i] === "$" && command[i + 1] === "(")) return "command substitution";
        if (command[i] === "\\" && '"\\$`\n'.includes(command[i + 1] ?? "")) i += 1;
        text += command[i];
      }
      if (i >= command.length) return "an unclosed quote";
      word = (word ?? "") + text;
    } else if (c === "`" || (c === "$" && next === "(")) {
      return "command substitution";
    } else if (c === "$" && next === "'") {
      // bash reads \' inside it, which the quote scan above doesn't
      return "$'...' quoting";
    } else if (c === "{" && !afterDollar) {
      // it makes new words after they were checked: find . -{delete,print}
      return "brace expansion";
    } else if (c === "(" || c === ")") {
      return "a subshell or process substitution";
    } else if (c === "#" && word === null) {
      while (i + 1 < command.length && command[i + 1] !== "\n") i += 1;
    } else if (c === ">" || (c === "&" && next === ">")) {
      // An fd number written against it (2>) is part of the redirection, not a word.
      if (word !== null && /^\d+$/.test(word)) word = null;
      end();
      i += c === "&" ? 1 : 0;
      while (command[i + 1] === ">" || command[i + 1] === "|") i += 1;
      if (command[i + 1] === "&" && /[\d-]/.test(command[i + 2] ?? "")) {
        // >&2, 2>&1, >&-: onto another fd, no file.
        i += 1;
        while (/[\d-]/.test(command[i + 1] ?? "")) i += 1;
      } else {
        if (command[i + 1] === "&") i += 1;
        redirect = "out";
      }
    } else if (c === "<") {
      if (word !== null && /^\d+$/.test(word)) word = null;
      end();
      let count = 1;
      while (command[i + 1] === "<") (count += 1), (i += 1);
      // A heredoc's body is text, not commands, but it can't be told apart here; <<< is fine.
      if (count !== 1 && count !== 3) return "a heredoc";
      if (command[i + 1] === ">") return "a read-write redirection";
      redirect = "in";
    } else if (c === "\n" || c === ";" || c === "|" || c === "&") {
      split();
    } else if (c === " " || c === "\t") {
      end();
    } else {
      word = (word ?? "") + c;
      dollar = c === "$";
    }
  }
  split();
  if (bad) return bad;
  for (const words of segments) {
    if (!words.length) continue;
    const why = programRefusal(words);
    if (why) return why;
  }
  return null;
}

function programRefusal(words: string[]): string | null {
  const [program, ...args] = words;
  if (/^[A-Za-z_]\w*=/.test(program)) return `a variable assignment (${program})`;
  if (PLAIN.has(program)) return null;
  switch (program) {
    case "rg":
      return args.some((arg) => abbreviates(arg, ["pre"])) ? "rg --pre runs a program" : null;
    case "date":
      return args.some((arg) => /^-[^-]*s/.test(arg) || abbreviates(arg, ["set"])) ? "date --set" : null;
    case "find": {
      const write = args.find((arg) => FIND_WRITES.has(arg));
      return write ? `find ${write}` : null;
    }
    case "sort":
      return args.some((arg) => /^-[^-]*o/.test(arg) || abbreviates(arg, ["output", "compress-program"])) ? "sort writing a file or running a program" : null;
    case "uniq":
      return args.filter((arg) => !arg.startsWith("-")).length > 1 ? "uniq with an output file" : null;
    case "sed":
      return sedRefusal(args);
    case "awk":
      return awkRefusal(args);
    case "git":
      return gitRefusal(args);
    default:
      return `${program} is not on the read-only list`;
  }
}

function sedRefusal(args: string[]): string | null {
  const scripts: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "-e" || arg === "--expression") scripts.push(args[(i += 1)] ?? "");
    else if (arg.startsWith("--expression=")) scripts.push(arg.slice(13));
    else if (/^-[nEr]+$/.test(arg) || arg === "--quiet" || arg === "--silent" || arg === "--regexp-extended" || arg === "--") continue;
    else if (arg.startsWith("-")) return `sed ${arg}`;
    else if (!scripts.length) scripts.push(arg);
  }
  for (const script of scripts) {
    SED_CMD.lastIndex = 0;
    // Each match ends past a command; a failed one puts lastIndex back to 0, which leaves text over.
    while (SED_CMD.lastIndex < script.length && SED_CMD.test(script));
    if (script.slice(SED_CMD.lastIndex).trim()) return "a sed script that is not plainly read-only";
  }
  return null;
}

function awkRefusal(args: string[]): string | null {
  let program: string | null = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "-F" || arg === "-v") i += 1;
    else if (arg.startsWith("-F") || arg.startsWith("-v")) continue;
    else if (arg.startsWith("-")) return `awk ${arg}`;
    else if (program === null) program = arg;
  }
  // > writes a file (>= compares), | and system() run programs, @ loads gawk extensions.
  return program === null || /system|\||>(?!=)|@/.test(program) ? "an awk program that may write or run something" : null;
}

function gitRefusal(args: string[]): string | null {
  let i = 0;
  for (; i < args.length && args[i].startsWith("-"); i += 1) {
    const arg = args[i];
    if (arg === "-C") i += 1;
    else if (!["--no-pager", "-P", "--no-optional-locks"].includes(arg) && !/^--(git-dir|work-tree)=/.test(arg)) return `git ${arg}`;
  }
  const [sub, ...rest] = args.slice(i);
  if (rest.some((arg) => arg.startsWith("-O") || abbreviates(arg, ["output", "ext-diff", "open-files-in-pager", "upload-pack", "exec"]))) return `git ${sub} writing a file or running a program`;
  if (GIT_READS.has(sub)) return null;
  const allowed =
    (sub === "branch" && rest.every((arg) => GIT_BRANCH_FLAGS.has(arg) || /^--(contains|merged|no-merged|sort|format|points-at)/.test(arg))) ||
    (sub === "tag" && (!rest.length || rest[0] === "-l" || rest[0] === "--list")) ||
    (sub === "remote" && (!rest.length || (rest.length === 1 && rest[0] === "-v") || rest[0] === "get-url" || rest[0] === "show")) ||
    (sub === "stash" && (rest[0] === "list" || rest[0] === "show")) ||
    (sub === "config" && ["--get", "--get-all", "--get-regexp", "--list", "-l"].includes(rest[0])) ||
    (sub === "reflog" && (!rest.length || rest[0] === "show" || rest[0].startsWith("-"))) ||
    (sub === "worktree" && rest[0] === "list");
  return allowed ? null : `git ${sub ?? ""} is not a read-only git command`.replace("  ", " ");
}

// The hook: the tool call's JSON on stdin; exit 2 with the reason on stderr refuses it (Claude reads
// the reason). Any failure here refuses too. exitCode, not exit(): on Windows a pipe write is async.
if (process.argv[2] === "--hook") {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    input += chunk;
  });
  process.stdin.on("end", () => {
    let why: string | null;
    try {
      const command: unknown = JSON.parse(input)?.tool_input?.command;
      why = typeof command === "string" ? refusal(command) : "no command to check";
    } catch (error) {
      why = `the check failed (${error instanceof Error ? error.message : String(error)})`;
    }
    if (why) {
      process.exitCode = 2;
      process.stderr.write(`Question mode (the Q button): this turn may only read, so the command was not run: ${why}. Bash here runs only read-only programs (cat, head, tail, ls, grep, rg, find, wc, sed -n, awk, jq, diff, read-only git ...), with no output redirection but to /dev/null, no $(...), subshells or variable assignments. Use Read, Grep or Glob, or say what you would run and let the user switch the button off Q.\n`);
    }
  });
}
