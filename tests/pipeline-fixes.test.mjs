// Regression tests for reviewed pipeline defects: module resolution, cycle paths, Python packages, ZIP overlap,
// runtime planning and interpretation, finalizeWithRuntime purity, report escaping and the CI CLI contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { scanEntries, textEntries, libsAvailable } from './helpers/scan-helpers.mjs';
import { finalizeWithRuntime } from '../docs/assets/engine/scan.mjs';
import { readZipDirectory } from '../docs/assets/engine/zip.mjs';
import { crc32 } from '../docs/assets/engine/util.mjs';
import { planRuntime, interpretRuntime } from '../docs/assets/engine/runtime-plan.mjs';
import { reportMarkdown, reportSarif } from '../docs/assets/engine/report.mjs';

const skip = libsAvailable ? false : 'TypeScript lib files not restored (node scripts/fetch-pinned-assets.mjs)';
const scanFiles = (files, o) => scanEntries(textEntries(files), o);
const of = (scan, ...rules) => scan.findings.filter(f => rules.includes(f.rule));
const edge = (scan, from, spec) => scan.graph.edges.find(e => e.from === from && e.specifier === spec);

test('tsconfig "*" path mapping falls back to package resolution when no target exists', { skip }, async () => {
  const s = await scanFiles({ 'package.json': JSON.stringify({ name: 'app', dependencies: { react: '^18.0.0' } }), 'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '*': ['types/*'] } } }), 'types/local.d.ts': 'export declare const l: number;\n', 'src/index.ts': "import React from 'react';\nimport { l } from 'local';\nexport const x = [React, l];\n" });
  assert.deepEqual(of(s, 'IMPORT_UNRESOLVED', 'DEP_UNDECLARED').map(f => f.title), []);
  assert.equal(edge(s, 'src/index.ts', 'react').status, 'external');
  assert.equal(edge(s, 'src/index.ts', 'local').to, 'types/local.d.ts');
});

test('tsconfig path aliases use the longest matching prefix, not file order', { skip }, async () => {
  const s = await scanFiles({ 'package.json': '{"name":"app"}', 'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'], '@/lib/*': ['lib/*'] } } }), 'lib/util.ts': 'export const u = 1;\n', 'src/index.ts': "import { u } from '@/lib/util';\nexport const x = u;\n" });
  assert.deepEqual(of(s, 'IMPORT_UNRESOLVED').map(f => f.title), []);
  assert.equal(edge(s, 'src/index.ts', '@/lib/util').to, 'lib/util.ts');
});

test('URL and scheme imports are classified as "url", not undeclared packages', { skip }, async () => {
  const s = await scanFiles({ 'package.json': '{"name":"app"}', 'src/main.js': "import confetti from 'https://esm.sh/canvas-confetti@1';\nimport 'virtual:pwa-register';\nimport x from '//cdn.example.com/x.js';\nconfetti(x);\n" });
  assert.deepEqual(of(s, 'DEP_UNDECLARED', 'IMPORT_UNRESOLVED').map(f => f.title), []);
  assert.deepEqual(s.graph.externalPackages, []);
  assert.ok(s.graph.edges.filter(e => e.from === 'src/main.js').every(e => e.status === 'url'));
});

test('.js/.mjs/.cjs specifiers resolve to .d.ts/.d.mts/.d.cts declarations', { skip }, async () => {
  const s = await scanFiles({ 'src/types.d.ts': 'export interface User { id: number }\n', 'src/m.d.mts': 'export interface M { m: 1 }\n', 'src/index.ts': "import type { User } from './types.js';\nexport const u: User = { id: 1 };\n", 'src/b.mts': "import type { M } from './m.mjs';\nexport const v: M = { m: 1 };\n" });
  assert.deepEqual(of(s, 'IMPORT_UNRESOLVED').map(f => f.title), []);
  assert.equal(edge(s, 'src/index.ts', './types.js').to, 'src/types.d.ts');
  assert.equal(edge(s, 'src/b.mts', './m.mjs').to, 'src/m.d.mts');
});

test('a trailing-slash directory import must have an index file', async () => {
  const s = await scanFiles({ 'src/a.js': "import x from './empty/';\nimport y from './full/';\nexport const root = new URL('./empty/', import.meta.url);\nexport default [x, y];\n", 'src/empty/readme.md': 'hi\n', 'src/full/index.js': 'export default 1;\n' });
  assert.equal(edge(s, 'src/a.js', './empty/').status, 'directory-without-index');
  assert.equal(edge(s, 'src/a.js', './full/').to, 'src/full/index.js');
  assert.ok(of(s, 'IMPORT_UNRESOLVED').some(f => f.file === 'src/a.js' && f.line === 1));
  assert.ok(!of(s, 'IMPORT_UNRESOLVED').some(f => f.line === 3), 'a folder URL (new URL("./dir/", import.meta.url)) needs no index');
  assert.equal(s.graph.edges.find(e => e.kind === 'url-asset').status, 'directory');
});

test('scripts that run build output are not reported as missing when a build script exists', async () => {
  const built = await scanFiles({ 'package.json': JSON.stringify({ name: 'app', scripts: { build: 'tsc', start: 'node dist/index.js' } }), 'src/index.js': 'export const x = 1;\n' });
  const f = of(built, 'PKG_SCRIPT_MISSING_FILE')[0];
  assert.ok(f && f.severity === 'info' && f.verification === 'potential', JSON.stringify(f));
  const unbuilt = await scanFiles({ 'package.json': JSON.stringify({ name: 'app', scripts: { start: 'node dist/index.js', dev: 'node src/missing.js' } }, null, 2), 'src/index.js': 'export const x = 1;\n' });
  assert.deepEqual(of(unbuilt, 'PKG_SCRIPT_MISSING_FILE').map(f => f.severity).sort(), ['medium', 'medium']);
});

test('root-relative HTML references also resolve against public/', async () => {
  const s = await scanFiles({ 'package.json': JSON.stringify({ name: 'app', devDependencies: { vite: '^5' } }), 'index.html': '<!doctype html><link rel="icon" href="/favicon.svg"><img src="/missing.png"><script type="module" src="/src/main.js"></script>', 'public/favicon.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'src/main.js': 'console.log(1);\n' });
  assert.deepEqual(of(s, 'BROKEN_REFERENCE').map(f => f.title), ['Referenced asset "/missing.png" does not exist']);
});

test('Python relative imports beyond the top-level package are flagged; valid ones are not', async () => {
  const s = await scanFiles({ 'pkg/__init__.py': 'x = 1\n', 'pkg/sub/__init__.py': '', 'pkg/sub/mod.py': 'from .. import x\nfrom ..helpers import h\nfrom .sibling import s\n', 'pkg/sub/sibling.py': 's = 2\n', 'pkg/helpers.py': 'def h():\n    return 1\n', 'pkg/a.py': 'from ..other import y\n', 'other.py': 'y = 3\n', 'loose/script.py': 'from . import z\n', 'outer/inner/__init__.py': '', 'outer/inner/m.py': 'from .. import q\n' });
  assert.deepEqual(of(s, 'PY_IMPORT_UNRESOLVED').map(f => `${f.file}:${f.line}`), ['pkg/a.py:1']);
});

test('Python absolute imports do not resolve against another package folder', async () => {
  const s = await scanFiles({ 'main.py': 'import sibling\n', 'pkg/__init__.py': '', 'pkg/sub/__init__.py': '', 'pkg/sub/sibling.py': 's = 1\n', 'pkg/sub/mod.py': 'import sibling\n', 'scripts/tool.py': 'import helpers\n', 'scripts/helpers.py': 'h = 1\n' });
  const resolved = s.graph.edges.filter(e => e.kind === 'python-import').map(e => `${e.from}->${e.to}`);
  assert.ok(!resolved.includes('main.py->pkg/sub/sibling.py') && !resolved.includes('pkg/sub/mod.py->pkg/sub/sibling.py'), resolved.join(', '));
  assert.ok(resolved.includes('scripts/tool.py->scripts/helpers.py'), 'script folders still resolve their own siblings');
});

test('import cycles are reported as real edge paths with the full group as affected', async () => {
  const s = await scanFiles({ 'a.js': "import { b } from './b.js';\nexport const a = () => b;\n", 'b.js': "import { c } from './c.js';\nimport { a } from './a.js';\nexport const b = () => c && a;\n", 'c.js': "import { b } from './b.js';\nexport const c = () => b;\n" });
  const has = (from, to) => s.graph.edges.some(e => e.from === from && e.to === to);
  for (const cycle of s.graph.cycles) cycle.forEach((m, i) => assert.ok(has(m, cycle[(i + 1) % cycle.length]), `edge ${m} -> ${cycle[(i + 1) % cycle.length]} exists`));
  const f = of(s, 'IMPORT_CYCLE')[0];
  assert.deepEqual([...f.affected].sort(), ['a.js', 'b.js', 'c.js']);
  assert.match(f.rootCause, /^a\.js → b\.js → a\.js\. .*3 mutually dependent/);
});

// Minimal stored ZIP writer for the overlap check.
const lh = (name, data) => { const n = Buffer.from(name), h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc32(data) >>> 0, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26); return Buffer.concat([h, n, data]); };
const ch = (name, data, off) => { const n = Buffer.from(name), c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc32(data) >>> 0, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42); return Buffer.concat([c, n]); };
test('a zero-length entry cannot hide overlapping ZIP entries', () => {
  const cData = Buffer.from('console.log("hidden");\n');
  const aData = Buffer.concat([lh('b.js', Buffer.alloc(0)), lh('c.js', cData)]);
  const aLocal = lh('a.txt', aData), aDataOff = 35;
  const cd = Buffer.concat([ch('a.txt', aData, 0), ch('b.js', Buffer.alloc(0), aDataOff), ch('c.js', cData, aDataOff + 34)]);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(3, 8); end.writeUInt16LE(3, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(aLocal.length, 16);
  assert.throws(() => readZipDirectory(Buffer.concat([aLocal, cd, end])), e => e.code === 'overlapping-entries');
});

test('Python module-load eligibility counts every loadable module and blocks the excess', () => {
  const files = Array.from({ length: 130 }, (_, i) => ({ path: `m${i}.py`, language: 'python', kind: 'source', content: 'x = 1\n' }));
  const perFile = new Map(files.map(f => [f.path, { parse: { ok: true }, functions: [] }]));
  const { plan, blocked } = planRuntime({ files, perFile, graph: {} }, { enableJs: false, enablePython: true });
  assert.equal(plan.modulesEligible, 130);
  assert.equal(plan.modulesPlanned, 120);
  assert.equal(blocked.filter(b => b.engine === 'python' && b.type === 'load').length, 10);
});

test('a test job cut short by cancellation is blocked, not a confirmed test-file error', () => {
  const disposed = { engine: 'js', type: 'tests', path: 'a.test.js', status: 'error', error: 'Sandbox disposed', tests: [{ name: 'ok', status: 'passed' }], registrationError: { name: 'SandboxError', message: 'Sandbox disposed' }, unhandledRejections: [] };
  const flagged = { engine: 'js', type: 'tests', path: 'b.test.js', status: 'cancelled', tests: [], unhandledRejections: [] };
  const res = interpretRuntime([disposed, flagged]);
  assert.deepEqual(res.findings.map(f => f.rule), []);
  assert.deepEqual(res.blocked.map(b => b.path), ['a.test.js', 'b.test.js']);
  assert.ok(res.blocked.every(b => /Cancelled/.test(b.reason) && !b.sandboxFailure));
  assert.equal(res.tests.length, 1, 'partial results that did run are kept');
  const real = interpretRuntime([{ ...disposed, error: 'Sandbox worker failed', registrationError: { name: 'SandboxError', message: 'Sandbox worker failed' } }]);
  assert.deepEqual(real.findings.map(f => f.rule), ['RUNTIME_TEST_FILE_ERROR'], 'real sandbox errors are still reported');
});

test('finalizeWithRuntime is pure and re-runs start from the static findings', async () => {
  const s0 = await scanFiles({ 'a.js': "import { b } from './b.js';\nexport const a = 1;\nexport const useB = () => b;\n", 'b.js': "import { a } from './a.js';\nexport const b = a + 1;\n", 'math.test.js': "test('adds', () => { expect(1).toBe(1); });\n" });
  const snapshot = JSON.stringify(s0.findings);
  const failing = [{ engine: 'js', type: 'tests', path: 'math.test.js', status: 'completed', tests: [{ name: 'adds', status: 'failed', error: { name: 'Error', message: 'boom' } }] }, { engine: 'js', type: 'load', status: 'completed', modules: [{ path: 'b.js', ok: false, error: { name: 'ReferenceError', message: "Cannot access 'a' before initialization", file: 'b.js', line: 2 } }] }];
  const s1 = finalizeWithRuntime(s0, failing);
  assert.equal(JSON.stringify(s0.findings), snapshot, 'input scan untouched');
  assert.equal(s1.findings.find(f => f.rule === 'IMPORT_CYCLE').verification, 'confirmed-runtime');
  const s2 = finalizeWithRuntime(s1, [{ engine: 'js', type: 'tests', path: 'math.test.js', status: 'completed', tests: [{ name: 'adds', status: 'passed' }] }]);
  assert.deepEqual(s2.findings.map(f => f.rule), ['IMPORT_CYCLE']);
  assert.equal(s2.findings[0].verification, 'potential');
  const s3 = finalizeWithRuntime(s2, failing);
  assert.equal(s3.findings.find(f => f.rule === 'IMPORT_CYCLE').evidence.filter(e => e.startsWith('Reproduced')).length, 1);
  assert.ok(!s3.runtime.blocked.some(b => /undefined/.test(b.capability)), 'blocked entries do not accumulate across runs');
});

test('reports escape untrusted text: SARIF URIs are percent-encoded, Markdown cannot inject structure', async () => {
  const s = await scanFiles({ 'src/my file#1.js': "import './gone.js';\n", 'src/we`ird.js': "import './gone2.js';\n" });
  const uris = reportSarif(s).runs[0].results.map(r => r.locations[0]?.physicalLocation.artifactLocation.uri).sort();
  assert.deepEqual(uris, ['src/my%20file%231.js', 'src/we%60ird.js']);
  const s1 = finalizeWithRuntime(await scanFiles({ 'math.test.js': "test('adds', () => { expect(1).toBe(2); });\n" }), [{ engine: 'js', type: 'tests', path: 'math.test.js', status: 'completed', tests: [{ name: 'adds\n## Injected heading', status: 'failed', error: { name: 'AssertionError', message: 'x\n\n- fake list item <img src=x onerror=alert(1)> [link](http://evil)' } }] }]);
  const md = reportMarkdown(s1) + reportMarkdown(s);
  assert.ok(!/^## Injected heading|^- fake list item/m.test(md), 'no injected heading or list item');
  assert.ok(!/(?<!\\)<img/.test(md) && !/(?<!\\)\]\(http/.test(md), 'HTML and links are escaped');
  assert.ok(md.includes('``src/we`ird.js:1:1``'), 'file names use a fence longer than any backtick run');
});

async function withCli(files, fn) {
  const project = new URL('../', import.meta.url).pathname;
  const dir = mkdtempSync(join(tmpdir(), 'cp-fix-'));
  try {
    await fs.mkdir(join(dir, '.codeproof', 'engine'), { recursive: true });
    await fs.copyFile(join(project, 'docs', 'integrations', 'cli.mjs'), join(dir, '.codeproof', 'cli.mjs'));
    await fs.copyFile(join(project, 'docs', 'assets', 'acorn.mjs'), join(dir, '.codeproof', 'acorn.mjs'));
    for (const name of await fs.readdir(join(project, 'docs', 'assets', 'engine'))) await fs.copyFile(join(project, 'docs', 'assets', 'engine', name), join(dir, '.codeproof', 'engine', name));
    for (const [path, content] of Object.entries(files)) { await fs.mkdir(join(dir, path, '..'), { recursive: true }); await fs.writeFile(join(dir, path), content); }
    return await fn(dir, () => spawnSync(process.execPath, ['.codeproof/cli.mjs'], { cwd: dir, encoding: 'utf8' }));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
const policy = extra => JSON.stringify({ version: 1, maxFiles: 100, maxFileBytes: 250000, failOnSeverity: 'critical', failOnParseError: true, ignorePaths: ['.codeproof'], ...extra });

test('CLI rejects invalid or unknown policy keys with exit 2', async () => {
  for (const bad of [{ maxTotalBytes: 0 }, { maxFiles: '10' }, { failOnSeverity: 'severe' }, { surprise: true }, { ignorePaths: [1] }]) {
    await withCli({ 'src/a.js': 'export const a = 1;\n', '.codeproof-policy.json': policy(bad) }, async (_dir, run) => {
      const x = run();
      assert.equal(x.status, 2, `${JSON.stringify(bad)}: ${x.stdout}${x.stderr}`);
      assert.match(x.stderr, /Policy validation failed/);
    });
  }
  await withCli({ 'src/a.js': 'export const a = 1;\n', '.codeproof-policy.json': '{ not json' }, async (_dir, run) => assert.equal(run().status, 2));
});

test('CLI fails the gate when files exist but none were analyzed', async () => {
  await withCli({ 'src/a.js': `export const a = ${JSON.stringify('x'.repeat(3000))};\n`, '.codeproof-policy.json': policy({ maxFileBytes: 1000, ignorePaths: ['.codeproof', '.codeproof-policy.json'] }) }, async (dir, run) => {
    const x = run();
    assert.equal(x.status, 1, x.stdout + x.stderr);
    assert.match(x.stdout, /::error title=CodeProof gate::none of the/);
    const json = JSON.parse(await fs.readFile(join(dir, 'codeproof-report.json'), 'utf8'));
    assert.equal(json.summary.gateFailed, true);
  });
});

test('CLI crashes exit 2, distinct from a policy failure', async () => {
  await withCli({ 'src/a.js': 'export const a = 1;\n', '.codeproof-policy.json': policy() }, async (dir, run) => {
    await fs.writeFile(join(dir, '.codeproof', 'engine', 'index.mjs'), "export const ingestEntries = async () => { throw new Error('engine exploded'); };\nexport const ENGINE_VERSION = 'x';\n");
    const x = run();
    assert.equal(x.status, 2, x.stdout + x.stderr);
    assert.match(x.stderr, /engine exploded/);
  });
});

test('CLI GitHub annotations escape workflow-command metacharacters', async () => {
  await withCli({ 'src/a%b,c:d.js': 'function unsafe(input){return eval(input)}\n', '.codeproof-policy.json': policy() }, async (_dir, run) => {
    const x = run();
    const line = x.stdout.split('\n').find(l => l.includes('JS_DYNAMIC_EXEC'));
    assert.ok(line, x.stdout + x.stderr);
    assert.ok(line.includes('file=src/a%25b%2Cc%3Ad.js,'), line);
    const message = line.slice(line.indexOf('::', 2) + 2);
    assert.ok(!/%(?!25|0D|0A)/.test(message) && !/[\r\n]/.test(message), message);
  });
});
