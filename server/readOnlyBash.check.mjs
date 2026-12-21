// Self-check for server/readOnlyBash.ts, the Q turns' Bash hook: `node server/readOnlyBash.check.mjs`
// (part of `npm test`). The commands it lets through, the ones it refuses, and the hook end to end.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { refusal } from "./readOnlyBash.ts";

const passes = [
  "ls -la", "cat a.ts | head -20", "grep -rn foo src && wc -l x", "cat x 2>/dev/null || echo none", "ls >/dev/null 2>&1",
  "sed -n '10,20p' f", "sed -n 's/a/b/gp' f", "sed -e '1d;$d' f", "awk -F, '{print $1}' f", "find . -name '*.ts' -type f",
  "git status", "git -C ../x log --oneline -5", "git diff HEAD~1 -- src", "git branch -a", "git stash list", "git config --get user.name",
  "sort -n f | uniq -c", "jq '.a | keys' f.json", "cd src && ls", "echo \"a > b\"", "grep 'x' f # a comment", "cat < f", "rg -n foo",
  "echo 'a;rm x'", "ls \\\n  -la", "echo ${HOME}", "grep x <<< \"$v\"", "git log --oneline --no-ext-diff", "git ls-files",
];
const refused = [
  "rm x", "ls > out", "echo x >> f", "cat a | tee b", "ls; rm -rf x", "echo $(rm x)", "echo `rm x`", "echo \"$(rm x)\"",
  "sed -i 's/a/b/' f", "sed 's/a/b/w out' f", "sed 's/a/b/e' f", "sed '1w out' f", "sed -f s.sed f", "find . -delete", "find . -exec rm {} \\;",
  "awk '{print > \"f\"}' x", "awk '{system(\"rm x\")}' x", "awk 'NR>1' x", "sort -o f f", "sort --compress-program=sh f", "uniq a b",
  "git commit -m x", "git branch -d x", "git -c core.pager=sh log", "git diff --output=f", "git stash", "git tag v1", "git config user.name x",
  "FOO=1 cat x", "(cd x; rm y)", "diff <(ls) <(ls a)", "python3 -c 'print(1)'", "xargs rm", "ls &> out", "cat <> f", "echo 'unclosed",
  "cat x >", "rg --pre sh foo", "/bin/rm x", "node x.js",
  "cat <<EOF\necho '\nEOF\nrm x #'", "echo $'\\'' ; rm x #'", "find . {-delete,-print}", "find . -{delete,print}", "sort --ou=f g",
  "git grep --op=rm x", "git ls-remote --upload-pack=x .", "git log --ou=f", "date -us 1", "rg --pr=sh x",
];
for (const command of passes) assert.equal(refusal(command), null, command);
for (const command of refused) assert.notEqual(refusal(command), null, command);

// The hook: exit 2 with the reason on stderr refuses, exit 0 lets it run, and bad input refuses.
const hook = fileURLToPath(new URL("./readOnlyBash.ts", import.meta.url));
const run = (input) => spawnSync(process.execPath, [hook, "--hook"], { input, encoding: "utf8", timeout: 10000 });
assert.equal(run(JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" } })).status, 0);
const no = run(JSON.stringify({ tool_name: "Bash", tool_input: { command: "touch x" } }));
assert.equal(no.status, 2);
assert.match(no.stderr, /touch is not on the read-only list/);
assert.equal(run("not json").status, 2);
console.log("readOnlyBash.check: ok");
