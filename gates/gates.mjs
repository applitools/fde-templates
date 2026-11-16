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

import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const FIELDS = ['name', 'description', 'type', 'jira', 'owner', 'backup_owner', 'support', 'install'];
export const TYPES = ['integration', 'companion-app', 'skill', 'internal-app'];
export const SUPPORT_LEVELS = ['as-is', 'best-effort', 'maintained', 'graduated'];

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
      results.push(fail(gate, `missing field: ${field}`, 'Run: node .fde/init.mjs'));
    } else if (isPlaceholder(meta[field]) && !template) {
      results.push(fail(gate, `${field} is still a placeholder`, 'Run: node .fde/init.mjs'));
    }
  }
  for (const key of Object.keys(meta)) {
    if (!FIELDS.includes(key)) results.push(fail(gate, `"${key}" is not an fde.yaml field`, `Allowed fields: ${FIELDS.join(', ')}`));
  }

  if (meta.type && !TYPES.includes(meta.type)) {
    results.push(fail(gate, `type "${meta.type}" is not valid`, `Use one of: ${TYPES.join(', ')}`));
  }
  if (meta.support && !isPlaceholder(meta.support) && !SUPPORT_LEVELS.includes(meta.support)) {
    results.push(fail(gate, `support "${meta.support}" is not valid`, `Use one of: ${SUPPORT_LEVELS.join(', ')}`));
  }
  if (!template) {
    if (meta.name && !isPlaceholder(meta.name) && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(meta.name)) {
      results.push(fail(gate, `name "${meta.name}" must be lowercase with hyphens`, 'Example: eyes-qtest-integration'));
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
  if (!existsSync(file)) return { meta: {}, results: [fail('fde.yaml', 'fde.yaml is missing', 'Run: node .fde/init.mjs')] };
  const meta = parseFlatYaml(readFileSync(file, 'utf8'));
  return { meta, results: validateMeta(meta, { template, repoName }) };
}

// ---------------------------------------------------------------- gate 2: README Install

export function checkReadme(root, { template = false } = {}) {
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
    return [fail(gate, 'README "## Install" section still contains TODO', 'Replace the TODO lines with real steps, then test them on a clean machine')];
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

export function checkTests(root, { type, files = listFiles(root) } = {}) {
  const gate = 'tests';
  if (type === 'skill') {
    const evals = files.filter((f) => /^evals\/.+\.(md|json|ya?ml)$/i.test(f) && !/(readme|example-case)\.md$/i.test(f));
    return evals.length
      ? [pass(gate, `${evals.length} eval case(s) found`)]
      : [warn(gate, 'no eval cases in evals/', 'Add at least one eval case: a prompt and what a good result looks like')];
  }
  const tests = files.filter((f) => TEST_FILE.test(f));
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
  if (skillFiles.length > 1) {
    const names = skillFiles.map((f) => f.split('/')[1]).join(', ');
    return [fail(gate, `${skillFiles.length} skills in one repo (${names}); FDE ships one skill per repo`, 'Move each extra skill into its own repo, made from fde-template-skill')];
  }

  const results = [];
  for (const f of skillFiles) {
    const text = readFileSync(join(root, f), 'utf8');
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!fm) {
      results.push(fail(gate, `${f} has no frontmatter`, 'Start the file with --- name: ... description: ... ---'));
      continue;
    }
    const meta = parseFlatYaml(fm[1]);
    const folder = f.split('/')[1];
    if (!meta.name) results.push(fail(gate, `${f} frontmatter has no name`, 'Add name: <skill-name>'));
    else if (meta.name !== folder) results.push(fail(gate, `${f} name "${meta.name}" does not match its folder "${folder}"`, 'Make them identical'));
    if (!template && folder === 'example-skill') {
      results.push(fail(gate, 'skills/example-skill is the template placeholder', 'Rename the folder and the name in SKILL.md to your skill name'));
    }
    if (!meta.description || meta.description.length < 20 || (!template && /^TODO\b/i.test(meta.description))) {
      results.push(fail(gate, `${f} needs a real description`, 'Say what the skill does and when to use it'));
    }
    if (!template && /\bTODO\b/.test(text.slice(fm[0].length))) {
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

// ---------------------------------------------------------------- runner

export function runGates(root, { template = false, repoName } = {}) {
  const files = listFiles(root);
  const isTemplate = template || /^fde-template-/.test(repoName ?? '');
  const { meta, results } = checkMetadata(root, { template: isTemplate, repoName });
  return [
    ...results,
    ...checkReadme(root, { template: isTemplate }),
    ...checkDependabot(root),
    ...checkSecrets(root, files),
    ...checkTests(root, { type: meta.type, files }),
    ...checkSkills(root, { type: meta.type, template: isTemplate, files }),
    ...checkOneDeliverable(root, { files }),
  ];
}

function main() {
  const args = process.argv.slice(2);
  const rootIdx = args.indexOf('--root');
  const root = rootIdx >= 0 ? args[rootIdx + 1] : process.cwd();
  const repoName = process.env.GITHUB_REPOSITORY?.split('/')[1];
  const results = runGates(root, { template: args.includes('--template'), repoName });
  const inCI = !!process.env.GITHUB_ACTIONS;

  const label = { pass: 'PASS', warn: 'WARN', fail: 'FAIL' };
  for (const r of results) {
    console.log(`${label[r.level]}  ${r.gate.padEnd(10)}  ${r.msg}`);
    if (r.fix && r.level !== 'pass') console.log(`      fix: ${r.fix}`);
    if (inCI && r.level === 'fail') console.log(`::error title=FDE gate: ${r.gate}::${r.msg}. ${r.fix ?? ''}`);
    if (inCI && r.level === 'warn') console.log(`::warning title=FDE gate: ${r.gate}::${r.msg}. ${r.fix ?? ''}`);
  }
  const failed = results.filter((r) => r.level === 'fail').length;
  const warned = results.filter((r) => r.level === 'warn').length;
  console.log(`\n${failed ? 'BLOCKED' : 'OK'}: ${failed} failed, ${warned} warning(s)`);
  process.exit(failed ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
