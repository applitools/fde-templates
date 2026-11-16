import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseFlatYaml, isPlaceholder, runGates, scanTextForSecrets, validateMeta } from './gates.mjs';

function repo(files) {
  const root = mkdtempSync(join(tmpdir(), 'fde-gates-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const GOOD_YAML = `name: eyes-qtest-integration
description: Sends Eyes test results to qTest test runs.
type: integration
jira: FDE-123
owner: "Ada Lovelace"
backup_owner: "Grace Hopper"
support: best-effort
install: See README.md, "Install".
`;
const GOOD = {
  'fde.yaml': GOOD_YAML,
  'README.md': '# x\n\n## Install\n\nnpm install -g x\n\n## Use\n',
  '.github/dependabot.yml': 'version: 2\nupdates:\n  - package-ecosystem: npm\n',
  'src/a.test.ts': 'test',
};
const failures = (root, opts) => runGates(root, opts).filter((r) => r.level === 'fail');

test('parses flat yaml with quotes and comments', () => {
  const y = parseFlatYaml('# c\nname: a-b\ndescription: "Has: colon"\nsupport: as-is # proposed\n');
  assert.deepEqual(y, { name: 'a-b', description: 'Has: colon', support: 'as-is' });
});

test('placeholders', () => {
  for (const v of ['', 'TODO', 'TODO: fill in', '<owner name>', '{{name}}']) assert.equal(isPlaceholder(v), true, v);
  assert.equal(isPlaceholder('Ada Lovelace'), false);
});

test('a complete repo passes', () => {
  assert.deepEqual(failures(repo(GOOD)), []);
});

test('missing fde.yaml fails', () => {
  const { ['fde.yaml']: _, ...rest } = GOOD;
  assert.match(failures(repo(rest))[0].msg, /fde\.yaml is missing/);
});

test('placeholder fields fail in a project, pass in a template', () => {
  const files = { ...GOOD, 'fde.yaml': GOOD_YAML.replace('FDE-123', 'TODO') };
  assert.match(failures(repo(files))[0].msg, /jira is still a placeholder/);
  assert.deepEqual(failures(repo(files), { template: true }), []);
  assert.deepEqual(failures(repo(files), { repoName: 'fde-template-integration' }), []);
});

test('bad enum values, bad jira key, same owner, name mismatch', () => {
  const bad = GOOD_YAML.replace('type: integration', 'type: cli')
    .replace('best-effort', 'gold')
    .replace('FDE-123', 'SUP-9')
    .replace('Grace Hopper', 'ada lovelace');
  const msgs = failures(repo({ ...GOOD, 'fde.yaml': bad }), { repoName: 'other' }).map((r) => r.msg).join('\n');
  for (const re of [/type "cli"/, /support "gold"/, /jira "SUP-9"/, /same person/, /does not match the repo name/]) assert.match(msgs, re);
});

test('README needs an Install section without TODO', () => {
  assert.match(failures(repo({ ...GOOD, 'README.md': '# x\n' }))[0].msg, /no "## Install"/);
  assert.match(failures(repo({ ...GOOD, 'README.md': '## Install\n\nTODO: steps\n' }))[0].msg, /still contains TODO/);
  assert.match(failures(repo({ ...GOOD, 'README.md': '## Install\n\n<!-- steps -->\n\n## Use\n' }))[0].msg, /is empty/);
});

test('Dependabot is required', () => {
  const { ['.github/dependabot.yml']: _, ...rest } = GOOD;
  assert.match(failures(repo(rest))[0].msg, /dependabot\.yml is missing/);
});

test('code repos need tests; skills only get a warning', () => {
  const { ['src/a.test.ts']: _, ...rest } = GOOD;
  assert.match(failures(repo(rest))[0].msg, /no test files/);

  const skill = {
    ...rest,
    'fde.yaml': GOOD_YAML.replace('type: integration', 'type: skill'),
    'skills/my-skill/SKILL.md': '---\nname: my-skill\ndescription: Converts Autonomous tests to Playwright when asked.\n---\nbody',
  };
  const res = runGates(repo(skill));
  assert.deepEqual(res.filter((r) => r.level === 'fail'), []);
  assert.equal(res.filter((r) => r.level === 'warn').length, 1);
});

test('skills need frontmatter that matches the folder', () => {
  const skill = {
    ...GOOD,
    'fde.yaml': GOOD_YAML.replace('type: integration', 'type: skill'),
    'skills/my-skill/SKILL.md': '---\nname: other\ndescription: short\n---\n',
  };
  const msgs = failures(repo(skill)).map((r) => r.msg).join('\n');
  assert.match(msgs, /does not match its folder/);
  assert.match(msgs, /needs a real description/);
});

test('the template placeholder skill fails in a project, passes in a template', () => {
  const skill = {
    ...GOOD,
    'fde.yaml': GOOD_YAML.replace('type: integration', 'type: skill'),
    'skills/example-skill/SKILL.md': '---\nname: example-skill\ndescription: TODO replace this with what the skill does.\n---\nTODO steps',
    'evals/example-case.md': 'x',
  };
  const msgs = failures(repo(skill)).map((r) => r.msg).join('\n');
  for (const re of [/template placeholder/, /needs a real description/, /still contains TODO/]) assert.match(msgs, re);
  const tpl = runGates(repo(skill), { template: true });
  assert.deepEqual(tpl.filter((r) => r.level === 'fail'), []);
  assert.equal(tpl.filter((r) => r.level === 'warn').length, 1, 'example-case.md does not count as an eval');
});

test('secret scan catches keys and committed env files, honours allow comment', () => {
  const key = 'AKIA' + 'ABCDEFGHIJKLMNOP';
  assert.equal(scanTextForSecrets(`aws = ${key}`)[0].rule, 'aws-access-key');
  assert.equal(scanTextForSecrets(`const apiKey = "${'a'.repeat(24)}"`)[0].rule, 'hardcoded-credential');
  assert.equal(scanTextForSecrets(`aws = ${key} // fde-gates:allow`).length, 0);
  assert.equal(scanTextForSecrets('const apiKey = process.env.APPLITOOLS_API_KEY').length, 0);

  const msgs = failures(repo({ ...GOOD, '.env': 'X=1\n', 'src/c.ts': `const t = "${key}"` })).map((r) => r.msg).join('\n');
  assert.match(msgs, /\.env is an env file/);
  assert.match(msgs, /src\/c\.ts:1 looks like a secret/);
  assert.doesNotMatch(msgs, new RegExp(key));
});

test('validateMeta works on plain values and catches a misspelled field', () => {
  const meta = parseFlatYaml(GOOD_YAML);
  assert.deepEqual(validateMeta(meta).filter((r) => r.level === 'fail'), []);
  const typo = { ...meta, backup_onwer: meta.backup_owner };
  delete typo.backup_owner;
  const msgs = validateMeta(typo).map((r) => r.msg).join('\n');
  assert.match(msgs, /missing field: backup_owner/);
  assert.match(msgs, /"backup_onwer" is not an fde.yaml field/);
});

test('jira: none is allowed for an internal-app only', () => {
  const meta = parseFlatYaml(GOOD_YAML);
  const fails = (m) => validateMeta(m).filter((r) => r.level === 'fail').map((r) => r.msg);
  assert.deepEqual(fails({ ...meta, type: 'internal-app', jira: 'none' }), []);
  assert.match(fails({ ...meta, jira: 'none' }).join(), /not an FDE ticket key/);
});

test('one skill per repo: a second skill fails', () => {
  const two = {
    ...GOOD,
    'fde.yaml': GOOD_YAML.replace('type: integration', 'type: skill'),
    'skills/figma-fidelity/SKILL.md': '---\nname: figma-fidelity\ndescription: Brings a coded page back in line with its Figma design.\n---\nsteps',
    'skills/autonomous-sync/SKILL.md': '---\nname: autonomous-sync\ndescription: Keeps an Autonomous test and a Playwright spec in step.\n---\nsteps',
  };
  const msgs = failures(repo(two)).map((r) => r.msg).join('\n');
  assert.match(msgs, /2 skills in one repo .*one skill per repo/);
  const one = { ...two };
  delete one['skills/autonomous-sync/SKILL.md'];
  assert.deepEqual(failures(repo(one)), []);
});

test('one deliverable per repo: a nested fde.yaml fails', () => {
  const msgs = failures(repo({ ...GOOD, 'tools/other/fde.yaml': GOOD_YAML })).map((r) => r.msg).join('\n');
  assert.match(msgs, /more than one deliverable in this repo: tools\/other\/fde\.yaml/);
  assert.deepEqual(failures(repo(GOOD)), []);
});
