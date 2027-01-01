#!/usr/bin/env bash
# Fills a new project's empty folder from a scaffold and makes it a git repo, nothing committed:
#   scaffold.sh <scaffold id> <project name> <GitHub owner>, run in that folder.
# server/newProject.ts runs it on every host (Git Bash on Windows) with no terminal, so each generator
# has to ask nothing: one that does gets no answer, makes nothing and often still exits 0 (checked below).
# The ids are shared/newProject.ts's. None installs its packages: the generators are told not to.
set -euo pipefail
id=$1 name=$2 owner=$3
scaffolds=$(cd "$(dirname "$0")" && pwd)/scaffolds
[ -z "$(ls -A)" ] || { echo "$PWD isn't empty."; exit 1; }

# The last part of an Android package: com.hahnca.<pkg>. No Java or Kotlin keyword can be one.
pkg=$(tr -cd a-z0-9 <<< "$name")
case $pkg in
abstract | as | assert | boolean | break | byte | case | catch | char | class | const | continue | default | do | double | else | enum | extends | false | final | finally | float | for | fun | goto | if | implements | import | in | instanceof | int | interface | is | long | native | new | null | object | package | private | protected | public | return | short | static | strictfp | super | switch | synchronized | this | throw | throws | transient | true | try | typealias | typeof | val | var | void | volatile | when | while) pkg=${pkg}app ;;
esac

vite() { npm create -y vite@latest . -- --template "$1"; }
# package.json as npm init has it, but ES modules. The newest version of each package named goes in it.
node_package() {
  npm init -y > /dev/null
  npm pkg set type=module
  npm pkg set private=true --json
  echo node_modules/ > .gitignore
}
add() { npm install --package-lock-only --no-audit --no-fund "$@"; }
express() {
  node_package
  npm pkg set scripts.start="node index.js"
  add express
  cat > index.js <<'JS'
import express from "express";

const app = express();
const port = process.env.PORT ?? 3000;

app.get("/", (req, res) => {
  res.send("It works.");
});

app.listen(port, () => console.log(`http://localhost:${port}`));
JS
}
# A folder of scaffolds/, with the project's name and package put in.
template() {
  cp -R "$scaffolds/$1/." .
  find . -type f ! -name '*.jar' -exec sed -i "s/__NAME__/$name/g; s/__PKG__/$pkg/g" {} +
}

case $id in
none) ;;
vue-ts | vue | react-ts | vanilla-ts) vite "$id" ;;
vue-router) npm create -y vue@latest . -- --ts --router ;;
next) npx -y create-next-app@latest . --yes --ts --app --skip-install --disable-git ;;
nuxt) npx -y nuxi@latest init . --template minimal --packageManager npm --no-install --gitInit=false --force ;;
svelte) npx -y sv@latest create . --template minimal --types ts --no-add-ons --no-install ;;
astro) npm create -y astro@latest . -- --template minimal --no-install --no-git --yes ;;
angular) npx -y @angular/cli@latest new "$name" --directory . --defaults --skip-install --skip-git --interactive=false ;;
node) node_package ;;
node-ts)
  node_package
  npm pkg set main=src/main.ts scripts.start="node src/main.ts" scripts.check="tsc --noEmit"
  add -D typescript @types/node
  mkdir src
  echo 'console.log("It works.");' > src/main.ts
  # Node runs the .ts files as they are, so only what it can strip.
  cat > tsconfig.json <<'JSON'
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "NodeNext",
    "types": ["node"],
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "erasableSyntaxOnly": true,
    "verbatimModuleSyntax": true,
    "allowImportingTsExtensions": true
  },
  "include": ["src"]
}
JSON
  ;;
express) express ;;
nest) npx -y @nestjs/cli@latest new . --skip-install --skip-git --package-manager npm ;;
python)
  printf '[project]\nname = "%s"\nversion = "0.1.0"\nrequires-python = ">=3.11"\ndependencies = []\n' "$name" > pyproject.toml
  printf 'def main():\n    print("It works.")\n\n\nif __name__ == "__main__":\n    main()\n' > main.py
  printf '__pycache__/\n.venv/\n' > .gitignore
  ;;
server-web)
  # The parts first: npm run inside a workspaces repo acts on the top one.
  mkdir server web
  (cd web && vite vue-ts)
  (cd server && express && rm package-lock.json .gitignore)
  node_package
  npm pkg set "workspaces[0]=server" "workspaces[1]=web" scripts.build="npm run build -w web" scripts.start="npm start -w server"
  npm pkg set scripts.dev='concurrently -n server,web "npm start -w server" "npm run dev -w web"'
  add -D concurrently
  ;;
# Run, not just found: corepack's pnpm is on the PATH before it works.
turbo) npx -y create-turbo@latest . --package-manager "$(pnpm -v > /dev/null 2>&1 && echo pnpm || echo npm)" --skip-install ;;
android-studio)
  # Google's command line for Android Studio's own New Project, Empty Activity (its one template),
  # downloaded the first time. It writes into the SDK it is given, so it gets a folder of its own
  # and the project is then pointed at the host's real SDK.
  cli=$HOME/.claude3/android-cli
  if [ "$(uname -s)" = Linux ]; then os=linux_x86_64 exe=android; else os=windows_x86_64 exe=android.exe; fi
  mkdir -p "$cli/sdk"
  if [ ! -x "$cli/$exe" ]; then
    curl -fsSL -m 120 "https://dl.google.com/android/cli/latest/$os/$exe" -o "$cli/download"
    chmod +x "$cli/download"
    mv "$cli/download" "$cli/$exe"
  fi
  "$cli/$exe" --sdk="$cli/sdk" --no-metrics create --name="$name" --application-id="com.hahnca.$pkg" --namespace="com.hahnca.$pkg" --output=.
  rm -f local.properties
  for sdk in "$HOME/Android/sdk" /opt/android-sdk; do
    if [ -d "$sdk" ]; then echo "sdk.dir=$sdk" > local.properties; break; fi
  done
  ;;
android-java)
  template android-java
  mkdir -p "app/src/main/java/com/hahnca/$pkg"
  mv app/src/main/MainActivity.java "app/src/main/java/com/hahnca/$pkg/"
  printf 'build/\n.gradle/\nlocal.properties\n*.apk\n' > .gitignore
  ;;
expo) npx -y create-expo-app@latest . --template blank --no-install ;;
# Asks for a package name when told ".", so it is given the folder by name.
electron) (cd .. && npm create -y @quick-start/electron@latest "$name" -- --template vue-ts --skip) ;;
csharp)
  template csharp
  mv main.cs "$name.cs"
  echo '*.exe' > .gitignore
  ;;
alexa)
  # What `ask new` copies for a skill on Lambda; it only works by asking. Its ask-resources.json names a retired Node.
  git clone -q --depth 1 -b ask-cli-x https://github.com/alexa/skill-sample-nodejs-hello-world .
  rm -rf .github LICENSE.txt
  sed -i "s/\"name\": *\"Hello World\"/\"name\": \"$name\"/" skill-package/skill.json
  cat > ask-resources.json <<'JSON'
{
  "askcliResourcesVersion": "2020-03-31",
  "profiles": {
    "default": {
      "skillMetadata": {
        "src": "./skill-package"
      },
      "code": {
        "default": {
          "src": "./lambda"
        }
      },
      "skillInfrastructure": {
        "type": "@ask-cli/lambda-deployer",
        "userConfig": {
          "runtime": "nodejs24.x",
          "handler": "index.handler",
          "awsRegion": "us-east-1"
        }
      }
    }
  }
}
JSON
  ;;
vscode)
  # Microsoft's own example: the usual generator (yo code) refuses to run as root.
  git clone -q --depth 1 --filter=blob:none --sparse https://github.com/microsoft/vscode-extension-samples .sample
  git -C .sample sparse-checkout set helloworld-sample
  cp -R .sample/helloworld-sample/. .
  rm -rf .sample README.md demo.gif
  npm pkg delete repository
  npm pkg set displayName="$name" description="$name" publisher=hahnca
  ;;
browser-extension) npx -y wxt@latest init . --template vue --pm npm ;;
*) echo "No scaffold called $id."; exit 1 ;;
esac

[ "$id" = none ] || [ -n "$(ls -A)" ] || { echo "The $id generator made no files. It may have stopped at a question."; exit 1; }
# Some generators name the package after their template.
[ ! -f package.json ] || npm pkg set name="$name"
# NestJS leaves it out with its git step, and the Git popup's commit adds everything not ignored.
[ ! -f package.json ] || [ -f .gitignore ] || printf 'node_modules/\ndist/\n' > .gitignore
# A generator's own repo and first commit (or the sample's) go: the first commit is the user's.
rm -rf .git
git init -q -b main
git remote add origin "git@github.com:$owner/$name.git"
# The first push is a plain `git push` (the Git popup's), which otherwise wants an upstream.
git config push.autoSetupRemote true
