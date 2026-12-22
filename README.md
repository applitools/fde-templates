# FDE templates

Start every Forward Deployed Engineering project here. Pick the type, run one command, and you get a private repo with the FDE standards already in place.

## 1. Pick the type

| Your deliverable... | Type | Template |
|---|---|---|
| Connects Eyes to another app or server (qTest, Jira, a CI system) | `integration` | [fde-template-integration](https://github.com/applitools/fde-template-integration) |
| Enhances Eyes without connecting to another system (like ImageTester) | `companion-app` | [fde-template-companion-app](https://github.com/applitools/fde-template-companion-app) |
| Is a Claude Skill or other AI tool for customers | `skill` | [fde-template-skill](https://github.com/applitools/fde-template-skill) |
| Is for Applitools staff, not customers | `internal-app` | [fde-template-internal-app](https://github.com/applitools/fde-template-internal-app) |
| Is a Chrome extension, for customers or staff | `chrome-extension` | [fde-template-chrome-extension](https://github.com/applitools/fde-template-chrome-extension) |

A skill for the FDE team itself does not get a repo. Add it to [FDE-Skills](https://github.com/applitools/FDE-Skills).

## 2. Start a project

You need an FDE Jira ticket, the [GitHub CLI](https://cli.github.com) logged in, and Node.js 20 or later.

```
git clone https://github.com/applitools/fde-templates.git
cd fde-templates
node scripts/new-project.mjs --type integration --name eyes-qtest-integration \
  --jira FDE-123 --description "Sends Eyes results to qTest test runs." \
  --owner "First Last" --backup-owner "First Last" --run
```

That creates the private repo in the Applitools org, fills in `fde.yaml`, and pushes the first commit. Leave off `--run` to see the commands without running them. Add `--product eyes`, `--product autonomous` or `--product "eyes, autonomous"` to say which Applitools products it works with; the Marketplace filters by it.

## 3. Build

Replace the `TODO` lines in the new repo's README, write your code and tests, and open a pull request. CI tells you what is missing.

## What every FDE repo gets

| Gate | Blocks the merge when |
|---|---|
| `fde.yaml` | A field is missing, a placeholder, or not an allowed value |
| README | There is no `## Install` section, or it is empty. A TODO in it is a warning while you work, and blocks the release: the publisher runs the gates with `release: true` |
| Secrets | A key, token or `.env` file is in the repo (current files and the pull request's commits). The full git history is scanned when a repo is brought in, and before every release |
| Tests | There are no test files, or `npm test` fails. Skills get a warning for missing eval cases instead. Chrome extensions must have the browser smoke test in `e2e/`, and get a warning for missing unit tests |
| Dependabot | `.github/dependabot.yml` is missing |
| Typecheck and build | The code does not compile |
| Manifest (Chrome extensions) | Not Manifest V3, version differs from `package.json`, the content security policy is loosened, or a permission or host pattern is not explained in the README `## Permissions` section. Access to every site (`<all_urls>`, `*://*/*`) needs a written justification there |
| Remote code (Chrome extensions) | `src/` or the built `dist/` uses `eval`, `new Function`, or loads a script from a URL |
| Lint (Chrome extensions) | `npm run lint` fails, including unsafe `innerHTML` |
| Action (GitHub Actions) | The file `action.yml` runs is not committed, or the committed `dist/` isn't the build of the source |

On a pull request the gates check the branch merged with the latest `main`, also when you press **Re-run jobs**. So after a fix on `main`, re-running is enough.

A run lists everything that is wrong, not just the first problem: a check that fails doesn't stop the others. The full list, with how to fix each one and the output of any command that failed, is on the run's summary page (**Details** on the check, then **Summary**). Only `npm ci` failing stops the checks that need the dependencies.

Each repo also gets a pull request checklist and a `CLAUDE.md` so AI coding tools follow the same rules. The standards in short form: [gates/STANDARDS.md](gates/STANDARDS.md).

## Existing repos

A repo that was built before FDE had standards is brought up to them with the **Bring a repo up to standards** form in `applitools/fde-requests`. The FDE App opens one pull request that adds only what is missing: `fde.yaml`, Dependabot, the gates workflow, an `## Install` section with a TODO for the owner to fill in, and `.gitignore` lines for env files and logs.

Two allowances for existing repos:

- **Name:** `fde.yaml` may use the repo's exact name, capitals included (`ImageTester`), instead of lowercase with hyphens.
- **Extension layout:** a Chrome extension may keep `manifest.json` in any folder except test and build folders, not only at `src/manifest.json`.

**Lighter gates (`kind: basic`)** are for stacks the templates don't cover yet: Java, C#, Python, mobile. They check `fde.yaml`, the README, Dependabot and secrets, but build and run nothing, and missing tests are only a warning. They move to full gates when their stack gets a template.

## Maintaining the templates

The gates are defined once, in this repo, and every FDE repo runs them from here:

- `gates/gates.mjs` is the gate script.
- `action.yml` runs that script against whichever repo calls it.
- `.github/workflows/gates.yml` is the workflow every FDE repo calls. It runs the script, the gitleaks scan, and for code repos the typecheck, tests and build.

Each FDE repo carries only a ten-line `fde-gates.yml` that calls the workflow at `@v1`. Nothing needs copying into a repo when a gate changes.

```
npm test                      # test the gate script
```

### Releasing a gate change

Merge the change to `main`. When CI passes there, it moves the `v1` tag, and every FDE repo uses the new gates on its next run. So merging is releasing: review a gate change with that in mind.

To undo one, revert it on `main`. If that can't wait, move the tag back by hand (the next merge moves it forward again):

```
git push -f origin <good commit>:refs/tags/v1
```

A change that would start failing repos that pass today should be announced first. If it needs a migration, release it as `v2` and move repos over one at a time.

### Shared files that are still copied

`init.mjs`, `STANDARDS.md`, the pull request checklist, and a local copy of the gate script (for `node .fde/gates.mjs` before pushing) are copied into each template. After changing one of them:

```
node scripts/sync-gates.mjs   # copy into the five templates checked out next to this repo
```

To add the gates to an older FDE repo:

```
node scripts/sync-gates.mjs --to ../some-existing-repo --kind code    # or --kind skill
```

Then add an `fde.yaml` there by hand; `init.mjs` needs the `type` line to exist first.

### One-time GitHub setup for this repo

This repo is private, so other repos cannot call its workflow until you allow it: Settings > Actions > General > Access > "Accessible from repositories in the 'applitools' organization". Then create the tag:

```
git tag v1 && git push origin v1
```

### One-time GitHub setup for each template repo

```
gh repo create applitools/fde-template-integration --private --source . --push
gh repo edit applitools/fde-template-integration --template
```

The Applitools org is on GitHub Free, where private repos cannot require checks before a merge. The gates still run and report on every pull request, and `applitools/fde-publisher` runs them again on the exact commit it is asked to release, so nothing that fails them is ever published. Releases are made only by `fde-publisher`; see "Releasing" in [gates/STANDARDS.md](gates/STANDARDS.md).
