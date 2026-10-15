// Generated regression tests must reproduce the defect they were generated for: they fail while it
// exists and pass once it is fixed. These tests run the generated files with the real Node and CPython.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { jsLiteral, pyLiteral, regressionTestFor } from '../docs/assets/engine/regression.mjs';
import { buildReport, reportMarkdown } from '../docs/assets/engine/report.mjs';
import { scanEntries, textEntries, runJsJobsInVm, libsAvailable } from './helpers/scan-helpers.mjs';

const skip = libsAvailable ? false : 'TypeScript lib files not restored';
const python = spawnSync('python3', ['--version']).status === 0;

function project(files) {
  const dir = mkdtempSync(join(tmpdir(), 'cp-regression-'));
  const write = (path, content) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), content); };
  for (const [path, content] of Object.entries(files)) write(path, content);
  return { dir, write, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
// The outer test runner marks child processes with NODE_TEST_CONTEXT, which turns a nested `node --test`
// into a silent reporter; run the generated test as an independent process instead.
const { NODE_TEST_CONTEXT, ...cleanEnv } = process.env;
const runNode = (dir, path) => spawnSync(process.execPath, ['--test', path], { cwd: dir, encoding: 'utf8', env: cleanEnv });

test('literals: JavaScript and Python renderings of generated inputs', () => {
  assert.equal(jsLiteral([1, null, 'a"b', { x: 1, 'y-z': [true] }, { __cp: 'undefined' }]), '[1, null, "a\\"b", { x: 1, "y-z": [true] }, undefined]');
  assert.equal(pyLiteral([1, null, true, false, 'a"b', { x: 1.5 }, 'Ünïcödé ✓']), '[1, None, True, False, "a\\"b", {"x": 1.5}, "Ünïcödé ✓"]');
  assert.equal(pyLiteral(Infinity), "float('inf')");
});

test('a reproduced JavaScript crash yields a regression test that fails until the defect is fixed', { skip, timeout: 60000 }, async () => {
  const files = {
    'package.json': JSON.stringify({ name: 'reg', type: 'module' }),
    'src/digits.js': '/** @param {number} n */\nexport function digits(n) {\n  const s = n > 0 ? String(n) : undefined;\n  return s.length;\n}\n',
  };
  const scan = await runJsJobsInVm(await scanEntries(textEntries(files), { runtime: true }));
  const crash = scan.findings.find(f => f.rule === 'RUNTIME_PROBE_CRASH' && f.file === 'src/digits.js');
  assert.ok(crash, 'probe crash reproduced');
  assert.equal(crash.verification, 'confirmed-runtime');
  assert.ok(crash.regressionTest?.code, 'regression test generated');
  assert.match(crash.regressionTest.code, /digits\(0\)/);
  const p = project(files);
  try {
    p.write(crash.regressionTest.path, crash.regressionTest.code);
    const before = runNode(p.dir, crash.regressionTest.path);
    assert.equal(before.status, 1, `fails while the defect exists\n${before.stdout}`);
    assert.match(before.stdout, /Cannot read properties of undefined/);
    p.write('src/digits.js', 'export function digits(n) {\n  const s = n > 0 ? String(n) : undefined;\n  return s ? s.length : 0;\n}\n');
    const after = runNode(p.dir, crash.regressionTest.path);
    assert.equal(after.status, 0, `passes once fixed\n${after.stdout}`);
  } finally { p.cleanup(); }
  assert.ok(buildReport(scan).findings.find(f => f.id === crash.id).regressionTest.code.includes('node:test'));
  assert.match(reportMarkdown(scan), /Regression test: generated for `tests\/codeproof-regression\.test\.mjs`/);
});

test('a NaN result yields a regression test that fails until the boundary is handled', { skip, timeout: 60000 }, async () => {
  const files = {
    'package.json': JSON.stringify({ name: 'reg', type: 'module' }),
    'src/mean.js': '/** @param {number[]} values */\nexport function mean(values) {\n  return values.reduce((a, b) => a + b, 0) / values.length;\n}\n',
  };
  const scan = await runJsJobsInVm(await scanEntries(textEntries(files), { runtime: true }));
  const nan = scan.findings.find(f => f.rule === 'RUNTIME_NAN_RESULT');
  assert.ok(nan?.regressionTest?.code, 'regression test generated for the NaN result');
  const p = project(files);
  try {
    p.write(nan.regressionTest.path, nan.regressionTest.code);
    assert.equal(runNode(p.dir, nan.regressionTest.path).status, 1);
    p.write('src/mean.js', 'export function mean(values) {\n  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;\n}\n');
    assert.equal(runNode(p.dir, nan.regressionTest.path).status, 0);
  } finally { p.cleanup(); }
});

test('non-exported functions get an explanation instead of an unrunnable test', () => {
  const t = regressionTestFor({ kind: 'crash', engine: 'js', entry: 'src/a.js', functionName: 'helper', exportName: null, args: [1], error: 'TypeError: x', findingRule: 'RUNTIME_PROBE_CRASH' });
  assert.equal(t.code, null);
  assert.match(t.note, /not exported/);
});

test('Python regression tests run under CPython and track the fix', { skip: python ? false : 'python3 not available' }, () => {
  const crash = regressionTestFor({ kind: 'crash', engine: 'python', module: 'inventory.stock', functionName: 'ratio', args: [1, 0], error: 'ZeroDivisionError: division by zero', findingRule: 'RUNTIME_PROBE_CRASH' });
  const nan = regressionTestFor({ kind: 'nan', engine: 'python', module: 'inventory.stock', functionName: 'average', args: [[]], findingRule: 'RUNTIME_NAN_RESULT' });
  const load = regressionTestFor({ kind: 'load', engine: 'python', module: 'inventory.stock', findingRule: 'RUNTIME_MODULE_LOAD' });
  const runPy = (dir, t) => spawnSync('python3', ['-I', '-c', `import sys; sys.path.insert(0, ${JSON.stringify(dir)}); ns = {}; exec(open(${JSON.stringify(join(dir, t.path))}).read(), ns); [f() for k, f in ns.items() if k.startswith('test_')]`], { encoding: 'utf8' });
  const p = project({ 'inventory/__init__.py': '', 'inventory/stock.py': 'def ratio(a, b):\n    return a / b\n\ndef average(xs):\n    return float("nan") if not xs else sum(xs) / len(xs)\n' });
  try {
    for (const t of [crash, nan]) { p.write(t.path, t.code); assert.notEqual(runPy(p.dir, t).status, 0, `${t.code}\nfails while the defect exists`); }
    p.write(load.path, load.code); assert.equal(runPy(p.dir, load).status, 0, 'module imports');
    p.write('inventory/stock.py', 'def ratio(a, b):\n    if b == 0:\n        raise ValueError("b must be non-zero")\n    return a / b\n\ndef average(xs):\n    return 0.0 if not xs else sum(xs) / len(xs)\n');
    for (const t of [crash, nan]) { p.write(t.path, t.code); const r = runPy(p.dir, t); assert.equal(r.status, 0, `${r.stderr}\npasses once fixed (a deliberate ValueError is acceptable)`); }
  } finally { p.cleanup(); }
});
