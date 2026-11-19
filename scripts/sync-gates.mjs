#!/usr/bin/env node
// Copies the shared files from this repo into each template repo checked out
// next to it: the init script, standards, PR checklist, the thin workflow that
// calls the gates here, and a local copy of the gate script for pre-push checks.
// CI never uses the local copy, so projects do not need re-syncing when a gate
// changes. Run this after changing init.mjs, STANDARDS.md or the workflow files.
//
// Usage: node scripts/sync-gates.mjs [--to <dir> --kind code|skill|chrome-extension]
//   With no flags: syncs the five sibling template repos.
//   With --to: syncs one existing project (use this to add the gates to an older FDE repo).

import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const hub = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(hub, 'gates');
const { values } = parseArgs({ options: { to: { type: 'string' }, kind: { type: 'string' } } });

const TEMPLATES = {
  'fde-template-integration': 'code',
  'fde-template-companion-app': 'code',
  'fde-template-internal-app': 'code',
  'fde-template-skill': 'skill',
  'fde-template-chrome-extension': 'chrome-extension',
};
const KINDS = ['code', 'skill', 'chrome-extension'];

function sync(target, kind) {
  const copy = (from, to) => {
    mkdirSync(dirname(join(target, to)), { recursive: true });
    cpSync(join(src, from), join(target, to));
  };
  copy('gates.mjs', '.fde/gates.mjs');
  copy('init.mjs', '.fde/init.mjs');
  copy('STANDARDS.md', '.fde/STANDARDS.md');
  copy('common/.github/pull_request_template.md', '.github/pull_request_template.md');
  copy(`common/.github/workflows/fde-gates.${kind}.yml`, '.github/workflows/fde-gates.yml');
  copy(`common/.github/workflows/release.${kind}.yml`, '.github/workflows/release.yml');
  // Extensions are npm projects, so they share the code Dependabot config.
  if (!existsSync(join(target, '.github/dependabot.yml'))) copy(`common/dependabot.${kind === 'skill' ? 'skill' : 'code'}.yml`, '.github/dependabot.yml');
  if (!existsSync(join(target, '.gitignore'))) copy('common/.gitignore', '.gitignore');
  console.log(`synced ${target} (${kind})`);
}

if (values.to) {
  if (!KINDS.includes(values.kind)) {
    console.error(`--kind must be one of: ${KINDS.join(', ')}`);
    process.exit(1);
  }
  sync(resolve(values.to), values.kind);
} else {
  for (const [name, kind] of Object.entries(TEMPLATES)) {
    const target = resolve(hub, '..', name);
    if (existsSync(target)) sync(target, kind);
    else console.log(`skipped ${name} (not found next to fde-templates)`);
  }
}
