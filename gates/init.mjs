#!/usr/bin/env node
// Fills in fde.yaml, package.json and the README title for a new FDE project.
// Asks for anything not passed as a flag.
//
// SOURCE OF TRUTH: applitools/fde-templates, gates/init.mjs.
//
// Usage: node .fde/init.mjs [--name x] [--description "..."] [--jira FDE-123]
//                           [--owner "First Last"] [--backup-owner "First Last"]
//                           [--support best-effort] [--product "eyes, autonomous"]

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { basename, join } from 'node:path';
import { parseFlatYaml, parseProducts, isPlaceholder, PRODUCTS, SUPPORT_LEVELS, TYPES } from './gates.mjs';

const root = process.cwd();
const { values } = parseArgs({
  options: {
    name: { type: 'string' },
    description: { type: 'string' },
    jira: { type: 'string' },
    owner: { type: 'string' },
    'backup-owner': { type: 'string' },
    support: { type: 'string' },
    product: { type: 'string' },
  },
});

const existing = existsSync(join(root, 'fde.yaml')) ? parseFlatYaml(readFileSync(join(root, 'fde.yaml'), 'utf8')) : {};
if (!TYPES.includes(existing.type)) {
  console.error(`fde.yaml has no valid type. Start from one of the FDE templates (${TYPES.join(', ')}).`);
  process.exit(1);
}

const questions = [
  {
    key: 'name',
    ask: 'Repo name (lowercase-with-hyphens)',
    def: /^fde-template-/.test(basename(root)) ? undefined : basename(root),
    ok: (v) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(v) || 'Use lowercase letters, numbers and hyphens',
  },
  { key: 'description', ask: 'One sentence a customer can read in the catalog', ok: (v) => v.length >= 10 || 'Write a full sentence' },
  { key: 'jira', ask: 'FDE Jira ticket (FDE-123; internal apps may enter none)', ok: (v) => /^FDE-\d+$/.test(v) || (existing.type === 'internal-app' && v === 'none') || 'Must look like FDE-123 (internal apps may use: none)' },
  { key: 'owner', ask: 'Owner (a named person)', ok: (v) => v.length >= 3 || 'Name a person' },
  { key: 'backup_owner', flag: 'backup-owner', ask: 'Backup owner (a second named person)', ok: (v) => v.length >= 3 || 'Name a person' },
  {
    key: 'support',
    ask: `Proposed support level (${SUPPORT_LEVELS.join(' | ')})`,
    def: 'best-effort',
    ok: (v) => SUPPORT_LEVELS.includes(v) || `Use one of: ${SUPPORT_LEVELS.join(', ')}`,
  },
];

const answers = {};
const rl = process.stdin.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : null;

for (const q of questions) {
  let v = values[q.flag ?? q.key];
  if (v !== undefined) {
    const res = q.ok(v.trim());
    if (res !== true) {
      console.error(`--${q.flag ?? q.key}: ${res}`);
      process.exit(1);
    }
  }
  while (v === undefined) {
    if (!rl && q.def) {
      v = q.def;
      break;
    }
    if (!rl) {
      console.error(`Missing --${q.flag ?? q.key} (not running in a terminal, so I cannot ask).`);
      process.exit(1);
    }
    const typed = (await rl.question(`${q.ask}${q.def ? ` [${q.def}]` : ''}: `)).trim() || q.def || '';
    const res = q.ok(typed);
    if (res === true) v = typed;
    else console.log(`  ${res}`);
  }
  answers[q.key] = v.trim();
}

// Optional: the Applitools products it works with. Blank leaves the field out of fde.yaml.
const productProblem = (list) => {
  const bad = list.filter((p) => !PRODUCTS.includes(p));
  if (bad.length) return `"${bad.join(', ')}" is not a product. Use one or both of: ${PRODUCTS.join(', ')}`;
  if (new Set(list).size !== list.length) return 'Name each product once';
  return null;
};
let products;
if (values.product !== undefined) {
  products = parseProducts(values.product);
  const res = productProblem(products);
  if (res) {
    console.error(`--product: ${res}`);
    process.exit(1);
  }
} else if (!isPlaceholder(existing.product)) {
  products = parseProducts(existing.product);
} else {
  products = [];
  while (rl) {
    const typed = parseProducts(await rl.question(`Products it works with (${PRODUCTS.join(', ')}, or both separated by a comma; blank for none): `));
    const res = productProblem(typed);
    if (!res) {
      products = typed;
      break;
    }
    console.log(`  ${res}`);
  }
}
rl?.close();

if (answers.owner.toLowerCase() === answers.backup_owner.toLowerCase()) {
  console.error('owner and backup_owner must be two different people.');
  process.exit(1);
}

const install = isPlaceholder(existing.install) ? 'See README.md, "Install".' : existing.install;
// Plain when YAML allows it, quoted otherwise.
const q = (s) => (/^[A-Za-z0-9(][^#]*$/.test(s) && !/:\s|:$|\s$/.test(s) ? s : JSON.stringify(s));

writeFileSync(
  join(root, 'fde.yaml'),
  [
    '# FDE repo metadata. All eight fields are required. The dashboard and catalog read this file.',
    '# Reference: https://claude.ai/artifact/BG5T3LmcFezVTWjMV5fa6A',
    `name: ${answers.name}`,
    `description: ${q(answers.description)}`,
    `type: ${existing.type}`,
    `jira: ${answers.jira}`,
    `owner: ${q(answers.owner)}`,
    `backup_owner: ${q(answers.backup_owner)}`,
    '# Proposed by the builder. Chris confirms or changes it at FDE approval.',
    `support: ${answers.support}`,
    `install: ${q(install)}`,
    ...(products.length ? ['# Optional. The Applitools products it works with.', `product: ${products.join(', ')}`] : []),
    '',
  ].join('\n'),
);

const pkgPath = join(root, 'package.json');
if (existsSync(pkgPath)) {
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  pkg.name = answers.name;
  pkg.description = answers.description;
  if (pkg.bin && typeof pkg.bin === 'object') {
    const [firstTarget] = Object.values(pkg.bin);
    pkg.bin = { [answers.name]: firstTarget };
  }
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
}

const readmePath = join(root, 'README.md');
if (existsSync(readmePath)) {
  const readme = readFileSync(readmePath, 'utf8')
    .replaceAll('{{name}}', answers.name)
    .replaceAll('{{description}}', answers.description)
    .replaceAll('{{jira}}', answers.jira)
    .replaceAll('{{owner}}', answers.owner)
    .replaceAll('{{backup_owner}}', answers.backup_owner)
    .replaceAll('{{support}}', answers.support);
  writeFileSync(readmePath, readme);
}

console.log(`\nDone. fde.yaml written for ${answers.name} (${existing.type}, ${answers.jira}).`);
console.log('Next: replace the TODO lines in README.md, then run: node .fde/gates.mjs');
