#!/usr/bin/env node
// FDE merge gates. Zero dependencies, runs on plain Node 20+.
//
// SOURCE OF TRUTH: applitools/fde-templates, gates/gates.mjs.
// CI in every FDE repo runs this file straight from fde-templates (see action.yml
// and .github/workflows/gates.yml there), so a change here reaches every repo.
// The copy in a project's .fde/ folder is only for checking before you push.
// Do not edit that copy; CI ignores it.
//
// Usage:  node .fde/gates.mjs [--template] [--root <dir>]
// Exit code 1 if any gate fails.

import { appendFileSync, readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const FIELDS = ['name', 'description', 'type', 'jira', 'owner', 'backup_owner', 'support', 'install'];
export const TYPES = ['integration', 'companion-app', 'skill', 'internal-app', 'chrome-extension'];
export const SUPPORT_LEVELS = ['as-is', 'best-effort', 'maintained', 'graduated'];
/** Fields a repo may leave out. `product` says which Applitools products a deliverable works with. */
export const OPTIONAL_FIELDS = ['product'];
export const PRODUCTS = ['eyes', 'autonomous'];

/** `product: eyes, autonomous` as a list. A deliverable can be for one product or both. */
export function parseProducts(value) {
  return String(value ?? '')
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
}

// ---------------------------------------------------------------- helpers

/** fde.yaml is a flat `key: value` file. This parses exactly that and nothing more. */
export function parseFlatYaml(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    const quoted = v.match(/^(['"])(.*)\1$/);
    v = quoted ? quoted[2] : v.replace(/\s+#.*$/, '').trim();
    out[m[1]] = v;
  }
  return out;
}

export function isPlaceholder(v) {
  return !v || /^TODO\b/i.test(v) || /^<.*>$/.test(v) || /^\{\{.*\}\}$/.test(v);
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'target', 'coverage', '.venv', '__pycache__']);

function walk(root, dir = root, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(root, join(dir, entry.name), out);
    } else if (entry.isFile()) {
      out.push(relative(root, join(dir, entry.name)).split(sep).join('/'));
    }
  }
  return out;
}

/** Tracked files when in a git repo, otherwise every file under root. */
export function listFiles(root) {
  try {
    const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const files = out.split('\n').filter(Boolean).filter((f) => existsSync(join(root, f)));
    if (files.length) return files;
  } catch {
    /* not a git repo */
  }
  return walk(root);
}

const pass = (gate, msg) => ({ gate, level: 'pass', msg });
const warn = (gate, msg, fix) => ({ gate, level: 'warn', msg, fix });
const fail = (gate, msg, fix) => ({ gate, level: 'fail', msg, fix });

// ---------------------------------------------------------------- gate 1: fde.yaml

/**
 * Validates fde.yaml values that are already parsed. No file access, so the
 * dashboard's "New FDE project" form can call it with the form fields.
 */
export function validateMeta(meta, { template = false, repoName } = {}) {
  const gate = 'fde.yaml';
  const results = [];

  for (const field of FIELDS) {
    if (!(field in meta)) {
      results.push(fail(gate, `missing field: ${field}`, 'Set it in fde.yaml. In a new repo, node .fde/init.mjs fills it in for you'));
    } else if (isPlaceholder(meta[field]) && !template) {
      results.push(fail(gate, `${field} is still a placeholder`, 'Set it in fde.yaml. In a new repo, node .fde/init.mjs fills it in for you'));
    }
  }
  for (const key of Object.keys(meta)) {
    if (!FIELDS.includes(key) && !OPTIONAL_FIELDS.includes(key)) {
      results.push(fail(gate, `"${key}" is not an fde.yaml field`, `Allowed fields: ${[...FIELDS, ...OPTIONAL_FIELDS].join(', ')}`));
    }
  }
  if ('product' in meta && !(template && isPlaceholder(meta.product))) {
    const products = parseProducts(meta.product);
    const bad = products.filter((p) => !PRODUCTS.includes(p));
    if (!products.length) results.push(fail(gate, 'product is empty', `Use one or both of: ${PRODUCTS.join(', ')}. Or leave the field out`));
    else if (bad.length) results.push(fail(gate, `product "${bad.join(', ')}" is not valid`, `Use one or both of: ${PRODUCTS.join(', ')}, for example product: eyes, autonomous`));
    else if (new Set(products).size !== products.length) results.push(fail(gate, 'product lists the same product twice', 'Name each product once'));
  }

  if (meta.type && !TYPES.includes(meta.type)) {
    results.push(fail(gate, `type "${meta.type}" is not valid`, `Use one of: ${TYPES.join(', ')}`));
  }
  if (meta.support && !isPlaceholder(meta.support) && !SUPPORT_LEVELS.includes(meta.support)) {
    results.push(fail(gate, `support "${meta.support}" is not valid`, `Use one of: ${SUPPORT_LEVELS.join(', ')}`));
  }
  if (!template) {
    // New repos are lowercase with hyphens. An existing repo brought into FDE keeps its name
    // (ImageTester, UiPath-ApplitoolsEyesHelper), so a name equal to the repo's is always fine.
    if (meta.name && !isPlaceholder(meta.name) && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(meta.name) && meta.name !== repoName) {
      results.push(fail(gate, `name "${meta.name}" must be lowercase with hyphens`, 'Example: eyes-qtest-integration. An existing repo may instead use its exact repo name'));
    }
    if (meta.name && repoName && !isPlaceholder(meta.name) && meta.name !== repoName) {
      results.push(fail(gate, `name "${meta.name}" does not match the repo name "${repoName}"`, 'Set name to the repo name'));
    }
    // Internal tools do not need a ticket: they may say `jira: none`.
    const noTicketOk = meta.type === 'internal-app' && meta.jira === 'none';
    if (meta.jira && !isPlaceholder(meta.jira) && !noTicketOk && !/^FDE-\d+$/.test(meta.jira)) {
      results.push(fail(gate, `jira "${meta.jira}" is not an FDE ticket key`, meta.type === 'internal-app' ? 'Example: FDE-123, or none for an internal tool with no ticket' : 'Example: FDE-123'));
    }
    if (meta.owner && meta.backup_owner && !isPlaceholder(meta.owner) && meta.owner.toLowerCase() === meta.backup_owner.toLowerCase()) {
      results.push(fail(gate, 'owner and backup_owner are the same person', 'Name a second person as backup_owner'));
    }
  }

  if (!results.length) results.push(pass(gate, template ? 'valid (template mode: placeholders allowed)' : 'all 8 fields valid'));
  return results;
}

export function checkMetadata(root, { template = false, repoName } = {}) {
  const file = join(root, 'fde.yaml');
  if (!existsSync(file)) return { meta: {}, results: [fail('fde.yaml', 'fde.yaml is missing', 'Add an fde.yaml with the eight fields (see gates/STANDARDS.md), or bring the repo in with the Bring a repo up to standards form')] };
  const meta = parseFlatYaml(readFileSync(file, 'utf8'));
  return { meta, results: validateMeta(meta, { template, repoName }) };
}

// ---------------------------------------------------------------- gate 2: README Install

/**
 * An Install section that still says TODO is a warning while the repo is being worked on, and a
 * failure when it's being released (`release`, set by the publisher): customers must never get a TODO.
 */
export function checkReadme(root, { template = false, release = false } = {}) {
  const gate = 'readme';
  const file = ['README.md', 'readme.md', 'Readme.md'].map((f) => join(root, f)).find(existsSync);
  if (!file) return [fail(gate, 'README.md is missing', 'Add a README.md with an "## Install" section')];

  const text = readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+Install/i.test(l));
  if (start === -1) return [fail(gate, 'README has no "## Install" section', 'Add "## Install" with the exact steps a customer runs')];

  let end = lines.findIndex((l, i) => i > start && /^##\s+/.test(l));
  if (end === -1) end = lines.length;
  const body = lines.slice(start + 1, end).filter((l) => l.trim());

  if (!body.length) return [fail(gate, 'README "## Install" section is empty', 'Write the exact steps a customer runs')];
  if (!template && body.some((l) => /\bTODO\b/.test(l))) {
    const fix = 'Replace the TODO lines with real steps, then test them on a clean machine';
    return release ? [fail(gate, 'README "## Install" section still contains TODO', `${fix}. A release can't ship with it`)] : [warn(gate, 'README "## Install" section still contains TODO', `${fix}. It must be done before a release`)];
  }
  return [pass(gate, 'README has an Install section')];
}

// ---------------------------------------------------------------- gate 3: Dependabot

export function checkDependabot(root) {
  const gate = 'dependabot';
  const file = ['.github/dependabot.yml', '.github/dependabot.yaml'].map((f) => join(root, f)).find(existsSync);
  if (!file) return [fail(gate, '.github/dependabot.yml is missing', 'Copy it from the FDE template for your type')];
  const text = readFileSync(file, 'utf8');
  if (!/^\s*updates:/m.test(text) || !/package-ecosystem:/.test(text)) {
    return [fail(gate, 'dependabot.yml has no update entries', 'Add at least one package-ecosystem entry')];
  }
  return [pass(gate, 'Dependabot is configured')];
}

// ---------------------------------------------------------------- gate 4: secrets

export const SECRET_RULES = [
  { id: 'private-key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/ },
  { id: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/ },
  { id: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { id: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { id: 'openai-key', re: /\bsk-(?:proj-)?[A-Za-z0-9]{32,}\b/ },
  { id: 'applitools-api-key', re: /APPLITOOLS_API_KEY\s*[:=]\s*['"]?[A-Za-z0-9]{30,}/ },
  {
    id: 'hardcoded-credential',
    re: /(?:api[_-]?key|apikey|secret|token|passwd|password)['"]?\s*[:=]\s*['"][A-Za-z0-9_\-/+=.]{20,}['"]/i,
  },
];

const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|jar|class|exe|dll|so|dylib|woff2?|ttf|mp4|mov|docx?|xlsx?|pptx?)$/i;
const SECRET_SKIP = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|\.fde\/gates\.mjs|gates\/gates\.mjs|gates\/gates\.test\.mjs)$/;

export function scanTextForSecrets(text) {
  const hits = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (line.includes('fde-gates:allow')) return;
    for (const rule of SECRET_RULES) {
      if (rule.re.test(line)) hits.push({ line: i + 1, rule: rule.id });
    }
  });
  return hits;
}

export function checkSecrets(root, files = listFiles(root)) {
  const gate = 'secrets';
  const results = [];
  for (const f of files) {
    if (BINARY_EXT.test(f) || SECRET_SKIP.test(f)) continue;
    const full = join(root, f);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size > 1_000_000) continue;
    if (/(^|\/)\.env(\.[\w-]+)?$/.test(f) && !/\.(example|sample|template)$/.test(f)) {
      results.push(fail(gate, `${f} is an env file and must not be committed`, 'Remove it from git and add it to .gitignore. Rotate any key it held.'));
      continue;
    }
    for (const hit of scanTextForSecrets(readFileSync(full, 'utf8'))) {
      results.push(
        fail(
          gate,
          `${f}:${hit.line} looks like a secret (${hit.rule})`,
          'Remove it, read it from an environment variable, and rotate the key. False positive? Add the comment fde-gates:allow on that line.',
        ),
      );
    }
  }
  if (!results.length) results.push(pass(gate, 'no secrets found'));
  return results;
}

// ---------------------------------------------------------------- gate 5: tests exist

const TEST_FILE = /(\.(test|spec)\.[cm]?[jt]sx?$)|((^|\/)(tests?|__tests__)\/.+\.[cm]?[jt]sx?$)|(^|\/)src\/test\/.+\.(java|kt)$|((^|\/)test_[^/]+\.py$)|(_test\.(py|go)$)/;

export function checkTests(root, { type, kind, files = listFiles(root) } = {}) {
  const gate = 'tests';
  if (kind === 'basic') {
    // Lighter gates, for stacks the templates don't cover yet (Java, C#, Python, mobile):
    // the gates don't build or run anything, so tests are encouraged but not required.
    const tests = files.filter((f) => TEST_FILE.test(f) || /(^|\/)[^/]*Tests?\.cs$/.test(f));
    return tests.length
      ? [pass(gate, `${tests.length} test file(s) found (lighter gates: not run here)`)]
      : [warn(gate, 'no test files found', 'Add tests. With the lighter gates they are not required yet, but they will be when this stack gets full gates')];
  }
  if (type === 'skill') {
    const evals = files.filter((f) => /^evals\/.+\.(md|json|ya?ml)$/i.test(f) && !/(readme|example-case)\.md$/i.test(f));
    return evals.length
      ? [pass(gate, `${evals.length} eval case(s) found`)]
      : [warn(gate, 'no eval cases in evals/', 'Add at least one eval case: a prompt and what a good result looks like')];
  }
  const tests = files.filter((f) => TEST_FILE.test(f));
  if (type === 'chrome-extension') {
    // Extensions need the browser smoke test. Unit tests are encouraged, not required.
    const smoke = tests.filter((f) => f.startsWith('e2e/'));
    const unit = tests.filter((f) => !f.startsWith('e2e/'));
    return [
      smoke.length
        ? pass(gate, `${smoke.length} browser test file(s) in e2e/`)
        : fail(gate, 'no browser smoke test in e2e/', 'Keep e2e/smoke.spec.ts from the template: it loads the extension in Chromium and checks it starts'),
      unit.length
        ? pass(gate, `${unit.length} unit test file(s) found`)
        : warn(gate, 'no unit tests', 'Put logic in src/lib/ (no chrome.* calls there) and test it with Vitest'),
    ];
  }
  return tests.length
    ? [pass(gate, `${tests.length} test file(s) found`)]
    : [fail(gate, 'no test files found', 'Add unit tests. The PR cannot merge without them.')];
}

// ---------------------------------------------------------------- gate 6: skills are well formed

export function checkSkills(root, { type, template = false, files = listFiles(root) } = {}) {
  const gate = 'skill';
  if (type !== 'skill') return [];
  const skillFiles = files.filter((f) => /^skills\/[^/]+\/SKILL\.md$/.test(f));
  if (!skillFiles.length) return [fail(gate, 'no skills/<skill-name>/SKILL.md found', 'Put the skill in its own folder under skills/')];
  const results = [];
  if (skillFiles.length > 1) {
    const names = skillFiles.map((f) => f.split('/')[1]).join(', ');
    results.push(fail(gate, `${skillFiles.length} skills in one repo (${names}); FDE ships one skill per repo`, 'Move each extra skill into its own repo, made from fde-template-skill'));
  }

  for (const f of skillFiles) {
    const text = readFileSync(join(root, f), 'utf8');
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    const meta = fm ? parseFlatYaml(fm[1]) : null;
    const folder = f.split('/')[1];
    if (!meta) results.push(fail(gate, `${f} has no frontmatter`, 'Start the file with --- name: ... description: ... ---'));
    else if (!meta.name) results.push(fail(gate, `${f} frontmatter has no name`, 'Add name: <skill-name>'));
    else if (meta.name !== folder) results.push(fail(gate, `${f} name "${meta.name}" does not match its folder "${folder}"`, 'Make them identical'));
    if (!template && folder === 'example-skill') {
      results.push(fail(gate, 'skills/example-skill is the template placeholder', 'Rename the folder and the name in SKILL.md to your skill name'));
    }
    if (meta && (!meta.description || meta.description.length < 20 || (!template && /^TODO\b/i.test(meta.description)))) {
      results.push(fail(gate, `${f} needs a real description`, 'Say what the skill does and when to use it'));
    }
    if (!template && /\bTODO\b/.test(text.slice(fm?.[0].length ?? 0))) {
      results.push(fail(gate, `${f} still contains TODO`, 'Finish the skill instructions'));
    }
  }
  if (!results.length) results.push(pass(gate, 'the skill is well formed'));
  return results;
}

// ---------------------------------------------------------------- gate 7: one deliverable per repo

/** A second fde.yaml below the root means a second deliverable living in this repo. */
export function checkOneDeliverable(root, { files = listFiles(root) } = {}) {
  const gate = 'one-repo';
  const nested = files.filter((f) => /(^|\/)fde\.ya?ml$/.test(f) && f.includes('/'));
  return nested.length
    ? [fail(gate, `more than one deliverable in this repo: ${nested.join(', ')}`, 'Give each deliverable its own repo, made from the FDE template for its type')]
    : [pass(gate, 'one deliverable in this repo')];
}

// ---------------------------------------------------------------- gates 8-10: Chrome extensions

export const MANIFEST_PATH = 'src/manifest.json';

/**
 * Where the extension's manifest is. It can be anywhere in the repo: src/manifest.json (the
 * template's layout) is used when it exists, otherwise the manifest.json closest to the top that
 * has a manifest_version. Test and build folders don't count. Null when there is none.
 */
export function findManifest(root, { files = listFiles(root) } = {}) {
  if (existsSync(join(root, MANIFEST_PATH))) return MANIFEST_PATH;
  const depth = (f) => f.split('/').length;
  const ignored = (dir) => SKIP_DIRS.has(dir) || /^(e2e|tests?|__tests__|fixtures)$/.test(dir);
  const found = files
    .filter((f) => /(^|\/)manifest\.json$/.test(f) && !f.split('/').some(ignored))
    .sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
  let broken = null;
  for (const f of found) {
    try {
      if (JSON.parse(readFileSync(join(root, f), 'utf8'))?.manifest_version !== undefined) return f;
    } catch {
      broken ??= f;
    }
  }
  return broken; // let checkManifest report the bad JSON
}

/** Host access that covers every site: <all_urls>, or a pattern whose host is just "*". */
export function isBroadHostPattern(p) {
  return p === '<all_urls>' || /^[a-z*]+:\/\/\*\//i.test(p);
}

/** Every permission and host pattern a manifest asks for, each with where it came from. */
export function manifestAccess(manifest) {
  const out = [];
  const add = (list, from) => {
    for (const v of Array.isArray(list) ? list : []) if (typeof v === 'string') out.push({ value: v, from });
  };
  add(manifest.permissions, 'permissions');
  add(manifest.optional_permissions, 'optional_permissions');
  add(manifest.host_permissions, 'host_permissions');
  add(manifest.optional_host_permissions, 'optional_host_permissions');
  for (const cs of Array.isArray(manifest.content_scripts) ? manifest.content_scripts : []) add(cs?.matches, 'content_scripts.matches');
  const seen = new Set();
  return out.filter((a) => !seen.has(a.value) && seen.add(a.value));
}

/** Lines of the README "## Permissions" section, or null when there is none. */
function permissionsSection(root) {
  const file = ['README.md', 'readme.md', 'Readme.md'].map((f) => join(root, f)).find(existsSync);
  if (!file) return null;
  const lines = readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+Permissions/i.test(l));
  if (start === -1) return null;
  let end = lines.findIndex((l, i) => i > start && /^##\s+/.test(l));
  if (end === -1) end = lines.length;
  return lines.slice(start + 1, end);
}

/** True when some line names the permission and gives a reason of at least three words. */
function explains(lines, value) {
  return lines.some((line) => {
    if (!line.includes(value)) return false;
    const reason = line.replace(value, ' ').replace(/[|`*_:\-]/g, ' ');
    return reason.split(/\s+/).filter((w) => /[a-z]/i.test(w)).length >= 3;
  });
}

const UNSAFE_CSP = /'unsafe-eval'|'unsafe-inline'|https?:|(^|\s)\*(\s|;|$)/i;

/** Manifest V3, version matches package.json, safe CSP, and every permission explained in the README. */
export function checkManifest(root, { type, template = false } = {}) {
  if (type !== 'chrome-extension') return [];
  const gate = 'manifest';
  const results = [];
  const readJson = (f) => {
    try {
      const json = JSON.parse(readFileSync(join(root, f), 'utf8'));
      if (json && typeof json === 'object') return json;
      results.push(fail(gate, `${f} is not a JSON object`, 'Fix the file'));
    } catch (e) {
      results.push(fail(gate, `${f} is not valid JSON (${e.message})`, 'Fix the JSON syntax'));
    }
    return null;
  };
  const where = findManifest(root);
  if (!where) results.push(fail(gate, 'no extension manifest.json in this repo', 'Commit the manifest.json with its manifest_version. It can be in any folder except test and build folders'));
  const manifest = where ? readJson(where) : null;
  const pkg = existsSync(join(root, 'package.json')) ? readJson('package.json') : null;

  if (manifest && manifest.manifest_version !== 3) {
    results.push(fail(gate, `manifest_version is ${manifest.manifest_version ?? 'missing'}, not 3`, 'Use Manifest V3. Chrome no longer runs V2 extensions'));
  }
  const pkgVersion = pkg?.version;
  // A package.json without a version (an existing extension that never used one) has nothing to compare.
  if (manifest && pkgVersion !== undefined && manifest.version !== pkgVersion) {
    results.push(fail(gate, `manifest version "${manifest.version}" does not match package.json version "${pkgVersion}"`, 'Set both to the same version'));
  }
  const csp = manifest?.content_security_policy;
  for (const [key, value] of Object.entries(csp && typeof csp === 'object' ? csp : {})) {
    if (key === 'extension_pages' && typeof value === 'string' && UNSAFE_CSP.test(value)) {
      results.push(fail(gate, `content_security_policy.extension_pages loosens the default policy: ${value}`, "Remove 'unsafe-eval', 'unsafe-inline' and remote sources. Bundle the code instead"));
    }
  }

  const access = manifest ? manifestAccess(manifest) : [];
  const lines = permissionsSection(root);
  if (!lines) {
    results.push(fail(gate, 'README has no "## Permissions" section', `List every permission and host pattern in the manifest, each with a one-line reason${access.length ? `: ${access.map((a) => a.value).join(', ')}` : ''}`));
  } else {
    if (!template && lines.some((l) => /\bTODO\b/.test(l))) {
      results.push(fail(gate, 'README "## Permissions" section still contains TODO', 'Give each permission a real reason'));
    }
    for (const a of access) {
      if (explains(lines, a.value)) continue;
      results.push(
        isBroadHostPattern(a.value)
          ? fail(gate, `"${a.value}" (${a.from}) gives access to every site and the README does not justify it`, 'Narrow it to the sites the extension needs, or explain in "## Permissions" why it needs every site')
          : fail(gate, `"${a.value}" (${a.from}) is not explained in the README`, 'Add it to "## Permissions" with a one-line reason'),
      );
    }
  }

  if (!results.length) results.push(pass(gate, `Manifest V3, ${access.length} permission(s), all explained in the README`));
  return results;
}

export const REMOTE_CODE_RULES = [
  { id: 'eval', re: /\beval\s*\(/ },
  { id: 'new-Function', re: /\bnew\s+Function\s*\(/ },
  { id: 'remote-script-tag', re: /<script\b[^>]*\bsrc\s*=\s*["']?(?:https?:)?\/\//i },
  { id: 'remote-importScripts', re: /\bimportScripts\s*\(\s*["'`](?:https?:)?\/\//i },
  { id: 'remote-import', re: /\bimport\s*(?:\(\s*|[^'"`;]*?\bfrom\s*)["'`]https?:\/\//i },
];

export function scanTextForRemoteCode(text) {
  const hits = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.includes('fde-gates:allow')) return;
    for (const rule of REMOTE_CODE_RULES) if (rule.re.test(line)) hits.push({ line: i + 1, rule: rule.id });
  });
  return hits;
}

const CODE_EXT = /\.(?:[cm]?[jt]sx?|html?)$/i;

/**
 * Manifest V3 bans running code that is not in the package, and the Web Store
 * rejects it. Scans src/ and, when it has been built, dist/ (bundled dependencies included).
 */
export function checkRemoteCode(root, { type, files = listFiles(root) } = {}) {
  if (type !== 'chrome-extension') return [];
  const gate = 'remote-code';
  // Only the template's layout keeps all its code in src/. Otherwise it can be anywhere in the repo.
  const inCode = findManifest(root, { files }) === MANIFEST_PATH ? (f) => f.startsWith('src/') : (f) => !/^(e2e|tests?|node_modules|dist)\//.test(f);
  const targets = files.filter((f) => inCode(f) && CODE_EXT.test(f) && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(f));
  const dist = join(root, 'dist');
  const built = existsSync(dist);
  if (built) {
    const walkAll = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, e.name);
        if (e.isDirectory()) walkAll(full);
        else if (CODE_EXT.test(e.name)) targets.push(relative(root, full).split(sep).join('/'));
      }
    };
    walkAll(dist);
  }
  const results = [];
  for (const f of targets) {
    for (const hit of scanTextForRemoteCode(readFileSync(join(root, f), 'utf8'))) {
      results.push(fail(gate, `${f}:${hit.line} runs code that is not in the package (${hit.rule})`, 'Bundle the code instead. Manifest V3 forbids this and the Web Store rejects it'));
    }
  }
  if (!results.length) results.push(pass(gate, built ? 'no remote code in src/ or dist/' : 'no remote code in src/ (dist/ not built, so bundled dependencies were not scanned)'));
  return results;
}

// ---------------------------------------------------------------- gate 11: GitHub Actions

/**
 * A GitHub Action runs from the repo itself at a tag, so the file action.yml points to must be
 * committed. In CI the gates run on a fresh checkout before anything is built, so "exists" means
 * "committed". (The gates workflow also checks it matches the source after a build.)
 */
export function checkAction(root) {
  const file = ['action.yml', 'action.yaml'].find((f) => existsSync(join(root, f)));
  if (!file) return [];
  const gate = 'action';
  const text = readFileSync(join(root, file), 'utf8');
  const using = text.match(/^\s*using:\s*['"]?([\w-]+)/m)?.[1] ?? '';
  if (!/^node\d+$/.test(using)) return [pass(gate, `${file} runs with ${using || 'an unknown runtime'}; nothing to check`)];
  const main = text.match(/^\s*main:\s*['"]?([^'"\s#]+)/m)?.[1];
  if (!main) return [fail(gate, `${file} has no runs.main`, 'Point runs.main at the built file, for example dist/index.js')];
  return existsSync(join(root, main))
    ? [pass(gate, `${main} is committed`)]
    : [fail(gate, `${file} runs ${main}, which is not committed`, 'Build it (npm run build) and commit it: customers run the committed file')];
}

// ---------------------------------------------------------------- runner

/**
 * `kind` is the gates workflow's kind: code, chrome-extension, skill, or basic (the lighter
 * gates for stacks the templates don't cover yet: nothing is built or run, tests only warn).
 */
const KIND_TYPES = { skill: 'skill', 'chrome-extension': 'chrome-extension' };

export function runGates(root, { template = false, repoName, kind, release = false } = {}) {
  const files = listFiles(root);
  const isTemplate = template || /^fde-template-/.test(repoName ?? '');
  // Every check runs whatever the others found. One that breaks on something odd in the repo is
  // reported as a failure of that gate, so it can't hide the rest.
  const run = (gate, check) => {
    try {
      return check();
    } catch (e) {
      return [fail(gate, `could not be checked: ${e.message}`, 'Fix that file. If it looks fine, tell the FDE team')];
    }
  };
  let meta = {};
  const metadata = run('fde.yaml', () => {
    const checked = checkMetadata(root, { template: isTemplate, repoName });
    meta = checked.meta;
    return checked.results;
  });
  // Without a valid type in fde.yaml, the workflow's kind still says which checks apply.
  const type = TYPES.includes(meta.type) ? meta.type : (KIND_TYPES[kind] ?? meta.type);
  return [
    ...metadata,
    ...(kind === 'basic' ? [pass('kind', 'lighter gates: this stack is not built or tested here yet')] : []),
    ...run('readme', () => checkReadme(root, { template: isTemplate, release })),
    ...run('dependabot', () => checkDependabot(root)),
    ...run('secrets', () => checkSecrets(root, files)),
    ...run('tests', () => checkTests(root, { type, kind, files })),
    ...run('action', () => checkAction(root)),
    ...run('skill', () => checkSkills(root, { type, template: isTemplate, files })),
    ...run('manifest', () => checkManifest(root, { type, template: isTemplate })),
    ...run('remote-code', () => checkRemoteCode(root, { type, files })),
    ...run('one-repo', () => checkOneDeliverable(root, { files })),
  ];
}

/**
 * GitHub shows at most 10 error annotations per step, so there is one per gate, listing everything
 * that gate found.
 */
export function annotations(results) {
  const escape = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  const out = [];
  for (const [level, command] of [['fail', 'error'], ['warn', 'warning']]) {
    const found = results.filter((r) => r.level === level);
    for (const gate of new Set(found.map((r) => r.gate))) {
      const lines = found.filter((r) => r.gate === gate).map((r) => `${r.msg}. ${r.fix ?? ''}`.trim());
      out.push(`::${command} title=FDE gate: ${gate}::${escape(lines.length > 1 ? lines.map((l) => `- ${l}`).join('\n') : lines[0])}`);
    }
  }
  return out;
}

/** Everything to fix, as Markdown for the run's summary page. */
export function summaryMarkdown(results) {
  const text = (s) => s.replace(/\s+/g, ' ').replace(/[\\`*_<>[\]|~]/g, '\\$&');
  const list = (level) =>
    results
      .filter((r) => r.level === level)
      .map((r, i) => `${i + 1}. **${text(r.gate)}**: ${text(r.msg)}${r.fix ? `<br>Fix: ${text(r.fix)}` : ''}`);
  const failed = list('fail');
  const warned = list('warn');
  const out = ['## FDE gates', '', failed.length ? `**${failed.length} to fix before this can merge**` : 'Nothing to fix in the repo checks.', '', ...failed];
  if (warned.length) out.push('', `**${warned.length} warning${warned.length === 1 ? '' : 's'}** (doesn't block the merge)`, '', ...warned);
  return out.join('\n') + '\n';
}

function main() {
  const args = process.argv.slice(2);
  const rootIdx = args.indexOf('--root');
  const root = rootIdx >= 0 ? args[rootIdx + 1] : process.cwd();
  // FDE_REPO_NAME is set when another repo (fde-publisher) runs the gates on this one.
  const repoName = process.env.FDE_REPO_NAME || process.env.GITHUB_REPOSITORY?.split('/')[1];
  // FDE_KIND comes from the gates workflow's kind input (see action.yml).
  // FDE_RELEASE is set by the publisher: the stricter rules for what customers get.
  const release = ['1', 'true'].includes(process.env.FDE_RELEASE ?? '');
  const results = runGates(root, { template: args.includes('--template'), repoName, kind: process.env.FDE_KIND || undefined, release });
  const inCI = !!process.env.GITHUB_ACTIONS;

  const label = { pass: 'PASS', warn: 'WARN', fail: 'FAIL' };
  for (const r of results) {
    console.log(`${label[r.level]}  ${r.gate.padEnd(10)}  ${r.msg}`);
    if (r.fix && r.level !== 'pass') console.log(`      fix: ${r.fix}`);
  }
  if (inCI) for (const line of annotations(results)) console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryMarkdown(results));
  const failed = results.filter((r) => r.level === 'fail').length;
  const warned = results.filter((r) => r.level === 'warn').length;
  console.log(`\n${failed ? 'BLOCKED' : 'OK'}: ${failed} failed, ${warned} warning(s)`);
  process.exit(failed ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
