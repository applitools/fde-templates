#!/usr/bin/env node
// Starts a new FDE project from the right template.
// Prints the commands by default. Add --run to execute them (needs the GitHub CLI, logged in).
//
// Usage:
//   node scripts/new-project.mjs --type integration --name eyes-qtest-integration \
//     --jira FDE-123 --description "Sends Eyes results to qTest test runs." \
//     --owner "First Last" --backup-owner "First Last" [--support best-effort] [--product "eyes, autonomous"] [--run]

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { TYPES, SUPPORT_LEVELS, PRODUCTS, parseProducts } from '../gates/gates.mjs';

const ORG = 'applitools';
const { values: v } = parseArgs({
  options: {
    type: { type: 'string' },
    name: { type: 'string' },
    jira: { type: 'string' },
    description: { type: 'string' },
    owner: { type: 'string' },
    'backup-owner': { type: 'string' },
    support: { type: 'string', default: 'best-effort' },
    product: { type: 'string' },
    run: { type: 'boolean', default: false },
  },
});

const problems = [];
if (!TYPES.includes(v.type)) problems.push(`--type must be one of: ${TYPES.join(', ')}`);
if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(v.name ?? '')) problems.push('--name must be lowercase-with-hyphens');
if (!/^FDE-\d+$/.test(v.jira ?? '') && !(v.type === 'internal-app' && v.jira === 'none')) problems.push('--jira must look like FDE-123 (an internal-app may pass: none)');
if ((v.description ?? '').length < 10) problems.push('--description must be a full sentence');
if (!v.owner) problems.push('--owner is required (a named person)');
if (!v['backup-owner']) problems.push('--backup-owner is required (a second named person)');
if (v.owner && v.owner.toLowerCase() === v['backup-owner']?.toLowerCase()) problems.push('owner and backup owner must be different people');
const products = parseProducts(v.product);
if (products.some((p) => !PRODUCTS.includes(p))) problems.push(`--product must be one or both of: ${PRODUCTS.join(', ')}`);
if (!SUPPORT_LEVELS.includes(v.support)) problems.push(`--support must be one of: ${SUPPORT_LEVELS.join(', ')}`);
if (problems.length) {
  console.error(problems.map((p) => `  ${p}`).join('\n'));
  process.exit(1);
}

const repo = `${ORG}/${v.name}`;
const steps = [
  ['gh', ['repo', 'create', repo, '--private', '--template', `${ORG}/fde-template-${v.type}`, '--description', v.description, '--clone']],
  ['node', ['.fde/init.mjs', '--name', v.name, '--description', v.description, '--jira', v.jira, '--owner', v.owner, '--backup-owner', v['backup-owner'], '--support', v.support, ...(products.length ? ['--product', products.join(', ')] : [])], v.name],
  ['git', ['add', '-A'], v.name],
  ['git', ['commit', '-m', `Initialize ${v.name} from fde-template-${v.type} (${v.jira})`], v.name],
  ['git', ['push', '-u', 'origin', 'HEAD'], v.name],
];

const quote = (a) => (/^[\w./:@=-]+$/.test(a) ? a : `"${a.replaceAll('"', '\\"')}"`);
const show = ([cmd, args, cwd]) => `${cwd ? `(cd ${cwd} && ` : ''}${cmd} ${args.map(quote).join(' ')}${cwd ? ')' : ''}`;

if (!v.run) {
  console.log('# Run these, or re-run this script with --run:\n');
  for (const s of steps) console.log(show(s));
  process.exit(0);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const [i, step] of steps.entries()) {
  const [cmd, args, cwd] = step;
  console.log(`> ${show(step)}`);
  execFileSync(cmd, args, { cwd, stdio: 'inherit' });
  if (i === 0) {
    // GitHub fills a templated repo a moment after creating it; wait for the files.
    for (let n = 0; n < 10 && !existsSync(join(v.name, 'fde.yaml')); n++) {
      await sleep(3000);
      try {
        execFileSync('git', ['pull', 'origin', 'main'], { cwd: v.name, stdio: 'ignore' });
      } catch {
        /* not ready yet */
      }
    }
    if (!existsSync(join(v.name, 'fde.yaml'))) {
      console.error(`The repo was created but the template files have not arrived. Wait a minute, run "git pull" in ${v.name}, then: node .fde/init.mjs`);
      process.exit(1);
    }
  }
}
console.log(`\nCreated https://github.com/${repo}`);
console.log('Next: replace the TODO lines in README.md and open your first pull request.');
