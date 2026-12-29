import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { annotations, summaryMarkdown, parseFlatYaml, parseProducts, isPlaceholder, isBroadHostPattern, runGates, scanTextForRemoteCode, scanTextForSecrets, validateMeta } from './gates.mjs';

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
    .replace('FDE-123', 'SUP-9')
    .replace('Grace Hopper', 'ada lovelace');
  const msgs = failures(repo({ ...GOOD, 'fde.yaml': bad }), { repoName: 'other' }).map((r) => r.msg).join('\n');
  for (const re of [/type "cli"/, /jira "SUP-9"/, /same person/, /does not match the repo name/]) assert.match(msgs, re);
});

test('a support line, which FDE no longer uses, never fails a repo', () => {
  for (const v of ['best-effort', 'as-is', 'gold', 'TODO', '']) {
    assert.deepEqual(failures(repo({ ...GOOD, 'fde.yaml': `${GOOD_YAML}support: ${v}\n` })), [], v);
  }
  assert.match(failures(repo({ ...GOOD, 'fde.yaml': `${GOOD_YAML}colour: red\n` }))[0].msg, /"colour" is not an fde\.yaml field/);
});

test('README needs an Install section; a TODO in it warns while working and fails a release', () => {
  assert.match(failures(repo({ ...GOOD, 'README.md': '# x\n' }))[0].msg, /no "## Install"/);
  assert.match(failures(repo({ ...GOOD, 'README.md': '## Install\n\n<!-- steps -->\n\n## Use\n' }))[0].msg, /is empty/);
  const todo = repo({ ...GOOD, 'README.md': '## Install\n\nTODO: steps\n' });
  assert.deepEqual(failures(todo), [], 'not a failure while the repo is being worked on');
  const w = runGates(todo).find((r) => r.gate === 'readme');
  assert.deepEqual([w.level, w.msg], ['warn', 'README "## Install" section still contains TODO']);
  assert.match(w.fix, /before a release/);
  assert.match(failures(todo, { release: true })[0].msg, /still contains TODO/, 'the publisher fails it');
});

test('fde.yaml fix hints work for repos made from a template and for existing ones', () => {
  const r = failures(repo({ ...GOOD, 'fde.yaml': GOOD_YAML.replace('jira: FDE-123', 'jira: TODO') }))[0];
  assert.match(r.fix, /^Set it in fde\.yaml\. In a new repo, node \.fde\/init\.mjs fills it in for you$/);
  const { ['fde.yaml']: _, ...noYaml } = GOOD;
  assert.match(failures(repo(noYaml))[0].fix, /Bring a repo up to standards form/);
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

test('product is optional, and lists eyes, autonomous or both', () => {
  const meta = parseFlatYaml(GOOD_YAML);
  const fails = (m, opts) => validateMeta(m, opts).filter((r) => r.level === 'fail').map((r) => r.msg);
  assert.deepEqual(fails(meta), []);
  assert.deepEqual(fails({ ...meta, product: 'eyes' }), []);
  assert.deepEqual(fails({ ...meta, ...parseFlatYaml('product: eyes, autonomous') }), []);
  assert.deepEqual(fails({ ...meta, product: '[Autonomous]' }), []);
  assert.match(fails({ ...meta, product: 'eyes, ufg' }).join(), /product "ufg" is not valid/);
  assert.match(fails({ ...meta, product: '' }).join(), /product is empty/);
  assert.match(fails({ ...meta, product: 'eyes, eyes' }).join(), /same product twice/);
  assert.deepEqual(fails({ ...meta, product: '{{product}}' }, { template: true }), []);
  assert.deepEqual(parseProducts(' Eyes , autonomous '), ['eyes', 'autonomous']);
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

// ---------------------------------------------------------------- Chrome extensions

const EXT_MANIFEST = {
  manifest_version: 3,
  name: 'x',
  version: '0.1.0',
  permissions: ['storage', 'notifications'],
  content_scripts: [{ matches: ['https://*.applitools.com/*'], js: ['content.js'] }],
};
const EXT_README = `# x

## Install

Load unpacked.

## Permissions

| Permission | Why |
|---|---|
| \`storage\` | Remembers the phrase you set |
| \`notifications\` | Tells you when the phrase appears |
| \`https://*.applitools.com/*\` | Reads Applitools pages to look for the phrase |

## Support
`;
const EXT = {
  'fde.yaml': GOOD_YAML.replace('type: integration', 'type: chrome-extension'),
  'README.md': EXT_README,
  '.github/dependabot.yml': GOOD['.github/dependabot.yml'],
  'package.json': JSON.stringify({ name: 'x', version: '0.1.0' }),
  'src/manifest.json': JSON.stringify(EXT_MANIFEST),
  'src/background.ts': 'chrome.runtime.onMessage.addListener(() => {});',
  'src/lib/match.test.ts': 'test',
  'e2e/smoke.spec.ts': 'test',
};
const ext = (overrides = {}, manifest = {}) => {
  const files = { ...EXT, 'src/manifest.json': JSON.stringify({ ...EXT_MANIFEST, ...manifest }), ...overrides };
  for (const [k, v] of Object.entries(files)) if (v === null) delete files[k];
  return repo(files);
};
const msgsOf = (root, opts) => failures(root, opts).map((r) => r.msg).join('\n');

test('a complete Chrome extension passes', () => {
  assert.deepEqual(failures(ext()), []);
});

test('extensions need the e2e smoke test; unit tests are a warning', () => {
  assert.match(msgsOf(ext({ 'e2e/smoke.spec.ts': null })), /no browser smoke test in e2e\//);
  const res = runGates(ext({ 'src/lib/match.test.ts': null }));
  assert.deepEqual(res.filter((r) => r.level === 'fail'), []);
  assert.match(res.find((r) => r.level === 'warn').msg, /no unit tests/);
});

test('manifest must exist, parse, be V3 and match the package version', () => {
  assert.match(msgsOf(ext({ 'src/manifest.json': null })), /no extension manifest\.json/);
  const bad = repo({ ...EXT, 'src/manifest.json': '{ nope' });
  assert.match(msgsOf(bad), /not valid JSON/);
  assert.match(msgsOf(ext({}, { manifest_version: 2 })), /manifest_version is 2, not 3/);
  assert.match(msgsOf(ext({}, { version: '0.2.0' })), /does not match package.json version "0.1.0"/);
  // An existing extension whose package.json has no version: nothing to compare, so no failure.
  assert.deepEqual(failures(ext({ 'package.json': JSON.stringify({ name: 'x' }) }, { version: '1.0.0' })), []);
});

test('a loosened content security policy fails', () => {
  for (const policy of ["script-src 'self' 'unsafe-eval'", "script-src 'self' https://cdn.example.com", "script-src 'self' 'unsafe-inline'"]) {
    assert.match(msgsOf(ext({}, { content_security_policy: { extension_pages: policy } })), /loosens the default policy/, policy);
  }
  assert.deepEqual(failures(ext({}, { content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" } })), []);
});

test('every permission and host pattern must be explained in README Permissions', () => {
  assert.match(msgsOf(ext({}, { permissions: ['storage', 'notifications', 'tabs'] })), /"tabs" \(permissions\) is not explained/);
  assert.match(msgsOf(ext({}, { host_permissions: ['https://api.example.com/*'] })), /"https:\/\/api\.example\.com\/\*" \(host_permissions\) is not explained/);
  assert.match(msgsOf(ext({ 'README.md': EXT_README.replace('Remembers the phrase you set', '') })), /"storage" \(permissions\) is not explained/);
  assert.match(msgsOf(ext({ 'README.md': EXT_README.replace(/## Permissions[\s\S]*?## Support/, '## Support') })), /no "## Permissions" section/);
});

test('broad host access needs a justification', () => {
  for (const p of ['<all_urls>', '*://*/*', 'https://*/*']) {
    assert.match(msgsOf(ext({}, { host_permissions: [p] })), /gives access to every site/, p);
    const justified = EXT_README.replace('## Support', `| \`${p}\` | Customers run Autonomous on their own domains, which we cannot list |\n\n## Support`);
    assert.deepEqual(failures(ext({ 'README.md': justified }, { host_permissions: [p] })), [], p);
  }
  assert.equal(isBroadHostPattern('https://*.applitools.com/*'), false);
});

test('TODO in README Permissions fails in a project, passes in a template', () => {
  const todo = EXT_README.replace('Remembers the phrase you set', 'TODO say why it needs storage');
  assert.match(msgsOf(ext({ 'README.md': todo })), /Permissions" section still contains TODO/);
  assert.deepEqual(failures(ext({ 'README.md': todo }), { template: true }), []);
});

test('remote code in src or dist fails', () => {
  assert.equal(scanTextForRemoteCode('eval(x)')[0].rule, 'eval');
  assert.equal(scanTextForRemoteCode('const f = new Function("a", "return a")')[0].rule, 'new-Function');
  assert.equal(scanTextForRemoteCode('<script src="https://cdn.example.com/x.js"></script>')[0].rule, 'remote-script-tag');
  assert.equal(scanTextForRemoteCode("importScripts('https://cdn.example.com/x.js')")[0].rule, 'remote-importScripts');
  assert.equal(scanTextForRemoteCode("await import('https://cdn.example.com/x.js')")[0].rule, 'remote-import');
  assert.equal(scanTextForRemoteCode('<script src="popup.js"></script> page.evaluate(fn)').length, 0);
  assert.equal(scanTextForRemoteCode('eval(x) // fde-gates:allow').length, 0);

  assert.match(msgsOf(ext({ 'src/content.ts': 'eval(code)' })), /src\/content\.ts:1 runs code that is not in the package \(eval\)/);
  assert.match(msgsOf(ext({ 'dist/background.js': 'var a=1;\nnew Function("x")' })), /dist\/background\.js:2 runs code/);
  assert.deepEqual(failures(ext({ 'src/lib/x.test.ts': 'eval(1)' })), [], 'test files are not shipped');
});

test('extension checks do not run for other types', () => {
  assert.deepEqual(failures(repo({ ...GOOD, 'src/x.ts': 'eval(code)' })), []);
});

test('one deliverable per repo: a nested fde.yaml fails', () => {
  const msgs = failures(repo({ ...GOOD, 'tools/other/fde.yaml': GOOD_YAML })).map((r) => r.msg).join('\n');
  assert.match(msgs, /more than one deliverable in this repo: tools\/other\/fde\.yaml/);
  assert.deepEqual(failures(repo(GOOD)), []);
});

// ---------------------------------------------------------------- existing repos brought into FDE

test('an existing repo may keep its own name, capitals and all; anything else must still match', () => {
  const yaml = GOOD_YAML.replace('name: eyes-qtest-integration', 'name: ImageTester');
  assert.deepEqual(failures(repo({ ...GOOD, 'fde.yaml': yaml }), { repoName: 'ImageTester' }), []);
  assert.match(msgsOf(repo({ ...GOOD, 'fde.yaml': yaml }), { repoName: 'imagetester' }), /must be lowercase with hyphens/);
  assert.match(msgsOf(repo({ ...GOOD, 'fde.yaml': yaml })), /must be lowercase with hyphens/, 'no repo name: the new-repo rule');
});

test('lighter gates (kind basic): tests only warn, and Java, Python and C# tests count', () => {
  const { ['src/a.test.ts']: _, ...noTests } = GOOD;
  const res = runGates(repo(noTests), { kind: 'basic' });
  assert.deepEqual(res.filter((r) => r.level === 'fail'), []);
  assert.match(res.find((r) => r.gate === 'tests').msg, /no test files found/);
  assert.equal(res.find((r) => r.gate === 'tests').level, 'warn');
  assert.match(res.find((r) => r.gate === 'kind').msg, /lighter gates/);
  for (const t of ['src/test/java/com/x/FooTest.java', 'tests/test_report.py', 'Helper.Tests/ActivityTests.cs']) {
    const r = runGates(repo({ ...noTests, [t]: 'x' }), { kind: 'basic' }).find((x) => x.gate === 'tests');
    assert.equal(r.level, 'pass', t);
  }
  assert.match(msgsOf(repo(noTests)), /no test files/, 'full gates still require tests');
  assert.deepEqual(failures(repo({ ...noTests, 'README.md': '# x\n' }), { kind: 'basic' }).map((r) => r.gate), ['readme'], 'the other gates still apply');
});

test('a GitHub Action must commit the file action.yml runs', () => {
  const action = "name: x\nruns:\n  using: node24\n  main: dist/index.js\n";
  assert.match(msgsOf(repo({ ...GOOD, 'action.yml': action })), /runs dist\/index\.js, which is not committed/);
  const built = repo({ ...GOOD, 'action.yml': action, 'dist/index.js': 'x' });
  assert.equal(runGates(built).find((r) => r.gate === 'action').msg, 'dist/index.js is committed');
  assert.match(msgsOf(repo({ ...GOOD, 'action.yml': 'runs:\n  using: node20\n' })), /has no runs\.main/);
  assert.equal(runGates(repo({ ...GOOD, 'action.yml': 'runs:\n  using: composite\n' })).find((r) => r.gate === 'action').level, 'pass');
  assert.equal(runGates(repo(GOOD)).find((r) => r.gate === 'action'), undefined, 'not an action: no action gate');
});

test('an existing extension may keep manifest.json at the top of the repo', () => {
  const top = { ...EXT, 'manifest.json': JSON.stringify(EXT_MANIFEST), 'background.js': 'chrome.runtime.onMessage.addListener(() => {});' };
  delete top['src/manifest.json'];
  delete top['src/background.ts'];
  assert.deepEqual(failures(repo(top)), []);
  assert.match(msgsOf(repo({ ...top, 'content.js': 'eval(code)' })), /content\.js:1 runs code that is not in the package/);
  assert.deepEqual(failures(repo({ ...top, 'e2e/helper.js': 'eval(1)' })), [], 'tests are not shipped');
  const other = { ...top, 'manifest.json': JSON.stringify({ name: 'not an extension manifest' }) };
  assert.match(msgsOf(repo(other)), /no extension manifest\.json/, 'a manifest.json without manifest_version is not the extension manifest');
});

test('the extension manifest can be in any folder', () => {
  const at = (path, manifest = EXT_MANIFEST, more = {}) => {
    const files = { ...EXT, [path]: JSON.stringify(manifest), ...more };
    delete files['src/manifest.json'];
    return repo(files);
  };
  for (const path of ['public/manifest.json', 'extension/manifest.json', 'packages/ext/app/manifest.json']) {
    assert.deepEqual(failures(at(path)), [], path);
    assert.match(msgsOf(at(path, { ...EXT_MANIFEST, manifest_version: 2 })), /manifest_version is 2, not 3/, `${path} still gets the other checks`);
  }
  assert.match(msgsOf(at('public/manifest.json', EXT_MANIFEST, { 'src/content.ts': 'eval(code)' })), /src\/content\.ts:1 runs code/);
  assert.match(msgsOf(at('extension/manifest.json', EXT_MANIFEST, { 'extension/a.js': 'eval(code)' })), /extension\/a\.js:1 runs code/);
  // A web app manifest higher up is skipped, and a test fixture is not the extension's manifest.
  assert.deepEqual(failures(at('extension/manifest.json', EXT_MANIFEST, { 'manifest.json': '{"name":"web app"}' })), []);
  assert.match(msgsOf(at('e2e/fixtures/manifest.json')), /no extension manifest\.json/);
  assert.match(msgsOf(at('extension/manifest.json', EXT_MANIFEST, { 'extension/manifest.json': '{ nope' })), /extension\/manifest\.json is not valid JSON/);
});

// ---------------------------------------------------------------- everything is listed

test('one problem never hides another', () => {
  // A package.json that isn't JSON used to crash the script before it listed anything.
  const broken = msgsOf(ext({ 'package.json': '{ nope', 'README.md': '# x\n', '.github/dependabot.yml': null }, { manifest_version: 2 }));
  for (const re of [/package\.json is not valid JSON/, /manifest_version is 2/, /no "## Install"/, /no "## Permissions"/, /dependabot\.yml is missing/]) assert.match(broken, re);
  // No manifest: the README is still checked.
  assert.match(msgsOf(ext({ 'src/manifest.json': null, 'README.md': '# x\n' })), /no extension manifest\.json[\s\S]*no "## Permissions"/);
  // No Permissions section: the fix names what to list.
  const fix = failures(ext({ 'README.md': '# x\n' })).find((r) => /Permissions/.test(r.msg)).fix;
  assert.match(fix, /storage, notifications, https:\/\/\*\.applitools\.com\/\*/);
  assert.match(msgsOf(ext({ 'src/manifest.json': 'null' })), /src\/manifest\.json is not a JSON object/);
});

test('without a valid fde.yaml, the kind still says which checks apply', () => {
  const noYaml = ext({ 'fde.yaml': null }, { manifest_version: 2 });
  assert.match(msgsOf(noYaml, { kind: 'chrome-extension' }), /fde\.yaml is missing[\s\S]*manifest_version is 2/);
  assert.match(msgsOf(repo({ ...GOOD, 'fde.yaml': GOOD_YAML.replace('type: integration', 'type: skil') }), { kind: 'skill' }), /type "skil" is not valid[\s\S]*no skills\//);
});

test('several skills: each one is still checked', () => {
  const root = repo({
    ...GOOD,
    'fde.yaml': GOOD_YAML.replace('type: integration', 'type: skill'),
    'skills/a/SKILL.md': 'TODO: write this',
    'skills/b/SKILL.md': '---\nname: c\ndescription: short\n---\n',
  });
  const msgs = msgsOf(root);
  for (const re of [/2 skills in one repo/, /a\/SKILL\.md has no frontmatter/, /a\/SKILL\.md still contains TODO/, /name "c" does not match/, /b\/SKILL\.md needs a real description/]) assert.match(msgs, re);
});

test('annotations: one per gate, so GitHub never cuts the list; the summary has every problem', () => {
  const secrets = Array.from({ length: 15 }, (_, i) => ({ gate: 'secrets', level: 'fail', msg: `f${i}.js:1 looks like a secret`, fix: '100% remove it' }));
  const results = [...secrets, { gate: 'manifest', level: 'fail', msg: '"<all_urls>" is not explained', fix: 'Explain it' }, { gate: 'tests', level: 'warn', msg: 'no unit tests' }, { gate: 'readme', level: 'pass', msg: 'fine' }];
  const lines = annotations(results);
  assert.equal(lines.length, 3);
  assert.ok(lines.every((l) => !l.includes('\n')));
  assert.match(lines[0], /^::error title=FDE gate: secrets::- f0\.js.*100%25 remove it%0A- f1\.js.*f14\.js/);
  assert.match(lines[2], /^::warning title=FDE gate: tests::no unit tests\./);
  const md = summaryMarkdown(results);
  assert.match(md, /\*\*16 to fix/);
  assert.match(md, /15\. \*\*secrets\*\*: f14\.js/);
  assert.match(md, /\\<all\\_urls\\>/, 'not swallowed as HTML');
  assert.match(md, /\*\*1 warning\*\*/);
  assert.doesNotMatch(md, /fine/);
});
