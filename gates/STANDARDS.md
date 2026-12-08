# FDE standards (short version)

Every FDE repo is held to these. CI enforces the first eight on every pull request, and a failing check blocks the merge.

| # | Rule | Enforced by |
|---|------|-------------|
| 1 | `fde.yaml` at the repo root, all eight fields filled in | `gates` check |
| 2 | README has an `## Install` section a customer can follow | `gates` check |
| 3 | No secrets in the repo, ever | `gates` check and `secret-scan` |
| 4 | Tests exist and pass (skills: eval cases, warning only; Chrome extensions: the browser smoke test in `e2e/` is required, unit tests are a warning only) | `gates` check and `npm test` |
| 5 | Dependabot is configured | `gates` check |
| 6 | One deliverable per repo: one `fde.yaml`, and a skill repo holds one skill | `gates` check |
| 7 | Code compiles with no type errors | `npm run typecheck` |
| 8 | Chrome extensions: Manifest V3, manifest version matches `package.json`, no loosened content security policy, every permission and host pattern explained in the README `## Permissions` section, no remote code (`eval`, `new Function`, scripts loaded from a URL), and lint passes | `gates` check and `npm run lint` |
| 9 | A human reviewer signs off in Jira after running `fde-code-review` | FDE review |

## Rules CI cannot check

- **Writes are off by default.** Anything that sends POST, PUT, PATCH or DELETE to Applitools or a customer system must go through one function that honours a dry-run setting, and dry-run is the default.
- **Keys come from environment variables.** Never from a file in the repo, never from a command-line flag, never printed in logs.
- **Say what data you touch.** The README "Data and safety" section lists what the deliverable reads, what it writes, and where data is sent.
- **Skills use the customer's own AI account.** State in the README what is sent to the model.
- **One named owner and one named backup owner.** People, not teams.
- **Name the repo for what it does.** The repo name and the `name` in `fde.yaml` are the same (the gates check this) and describe the deliverable: `eyes-qtest-integration`, `applitools-figma-fidelity`. No person's name, and no catch-all names such as `tools`, `skills` or `utils`. The reviewer checks the name at approval, and renaming later breaks every install link, so get it right at the start.

## Testing against a real Applitools account

Unit tests never need an Applitools account. They fake the Eyes server (the integration template shows how: `ApplitoolsClient` takes its own `fetch`) and must pass with no key set. That is what CI runs.

Tests that talk to a real Eyes server are yours to set up, with your own account:

- **Use your own Applitools account** or the sandbox account you were given for FDE work. Never a customer's key, and never a shared production key.
- **Settings come from environment variables:** `APPLITOOLS_API_KEY`, and `APPLITOOLS_SERVER_URL` when the account is not on the public cloud (`https://eyesapi.applitools.com`). Keep them in `.env` (copy `.env.example`) or set them in your shell. `.env` is never committed.
- **Live tests skip themselves when there is no key.** Put them in files ending `.live.test.ts` and wrap them in `describe.skipIf(!process.env.APPLITOOLS_API_KEY)`, so `npm test` passes on a machine without a key and says the live tests were skipped.
- **Create your own test data.** Make the baselines and batches your tests rely on in your own account. Never copy screenshots, results or names out of a customer's account.
- **Tell the next person how.** The README `## Develop` section says how to run the live tests and what the account needs (for example: "one batch named X with two tests"), so a reviewer can run them with their own key.

CI has no Applitools key, so live tests are skipped there. Reviewers run them with their own account.

## Releasing

Only `fde-publisher` releases anything. It publishes exactly the code a reviewer approved, as the FDE GitHub App, and it is the only way an FDE deliverable reaches a customer. **Never create a git tag or a GitHub release yourself.** Once a repo is public, GitHub refuses tags from anyone but the FDE App.

1. **Get every change reviewed.** Before you merge a pull request into `main`, someone else in the FDE team approves it. A change merged without a review has to be reviewed with the release, by someone who didn't write it.
2. **Request the release** on the FDE Hub: <https://fde.applioracle.com/release>. Pick the repo and how big the change is. The FDE App opens a `Release vX.Y.Z` pull request that raises the version, lists what ships, and asks the FDE team to approve it.
3. **That's it.** When a release approver approves the pull request, the publish job begins within 5 minutes and takes about a minute. The pull request gets a comment when it's published, or says what stopped it. Follow it on <https://fde.applioracle.com/releases>.

**Approving a release:** open the pull request, then Files changed → Review changes → **Approve**. Review everything since the last release, not just the version bump: the FDE App's comment lists it and flags anything merged without a review. Approve before anyone merges it. A merge without an approval releases nothing, and a merged pull request can't be approved, so it would have to be requested again. On the first release of a private repo, approving makes the repo public: check its history for customer names first. The FDE App's comment names who can approve.

**Hotfix** (a fix that must ship without the other work merged since the last release): create `hotfix/vX.Y` from the last release tag, make the fix there, and open a `Release vX.Y.Z` pull request into that branch instead of `main`, raising the version yourself. The Hub doesn't request these, so once it's approved, ask an FDE approver to publish it (`fde-publisher` → Run workflow, with the repo and the pull request number). After it is published, merge the hotfix branch back into `main`. Say it is a hotfix in the title so reviewers pick it up first.

## Before you push

```
npm run check
```

Every FDE repo has this command, whatever its type. It runs everything CI runs for that type (type check, lint, tests, build and the FDE gates), so a green local run should mean a green `gates` check on your PR. The full-history secret scan runs only in CI. To run only the FDE gates: `node .fde/gates.mjs`.

The gates in `.fde/` are a local copy. CI does not use this copy. It runs the published gates straight from `applitools/fde-templates` (the version tagged `v1`), so a published gate change applies to every repo at once. If your local run passes and CI fails, your copy is out of date: CI is right.

Do not edit anything in `.fde/`.
