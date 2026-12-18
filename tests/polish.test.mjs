// Regression tests for the polish pass: analyzer false positives, ignore rules, report text and secret masking.
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from '../docs/vendor/typescript.mjs';
import { analyzeJsFile } from '../docs/assets/engine/js-rules.mjs';
import { normalizePath, isIgnoredByPolicy, normalizeIgnoreRule } from '../docs/assets/engine/paths.mjs';
import { ingestEntries } from '../docs/assets/engine/ingest.mjs';
import { reportSarif } from '../docs/assets/engine/report.mjs';
import { filterFindings } from '../docs/assets/engine/findings.mjs';
import { maskSecret, findSecrets } from '../docs/assets/engine/util.mjs';
import { acceptedPath, defaultPolicy } from '../docs/assets/core.mjs';

const jsRules = content => analyzeJsFile({ path: 'a.js', content, language: 'javascript' }, { ts }).findings.map(f => f.rule);

test('async array callbacks always return a promise, so they are not missing a return', () => {
  assert.ok(!jsRules('async function f(xs) { await Promise.all(xs.map(async x => { await save(x); })); }').includes('JS_ARRAY_CALLBACK_RETURN'));
  assert.ok(jsRules('function f(xs) { return xs.map(x => { x * 2; }); }').includes('JS_ARRAY_CALLBACK_RETURN'));
});

test('typeof compared with a relational operator is not an invalid typeof check', () => {
  assert.ok(!jsRules('const ok = typeof window > "u";').includes('JS_INVALID_TYPEOF'));
  assert.ok(jsRules('const ok = typeof window === "undefind";').includes('JS_INVALID_TYPEOF'));
});

test('a <= length loop that handles the last index on purpose is not off by one', () => {
  assert.ok(!jsRules('function f(s) { let out = ""; for (let i = 0; i <= s.length; i++) { if (i === s.length) break; out += s[i]; } return out; }').includes('JS_OFF_BY_ONE'));
  assert.ok(jsRules('function f(a) { let t = 0; for (let i = 0; i <= a.length; i++) t += a[i]; return t; }').includes('JS_OFF_BY_ONE'));
});

test('a private key header with only placeholder text is not reported; one with key material is', () => {
  assert.equal(findSecrets('const doc = "-----BEGIN PRIVATE KEY-----\\nXXXX\\nXXXX\\n-----END PRIVATE KEY-----";').length, 0);
  const pem = `-----BEGIN PRIVATE KEY-----\n${'Q'.repeat(64)}\n-----END PRIVATE KEY-----\n`;
  assert.equal(findSecrets(pem).length, 1);
});

test('short secrets reveal at most two characters when masked', () => {
  assert.equal(maskSecret('abcdefgh'), 'ab******…(8 chars)');
  assert.match(maskSecret('abcdefghijklmnopqrstuvwxyz'), /^abcd\*{12}…\(26 chars\)$/);
  assert.equal(maskSecret('abc'), '***');
});

test('ignore rules written with a trailing slash, ./ or backslashes still match', async () => {
  for (const rule of ['node_modules/', './node_modules', 'node_modules\\']) assert.equal(normalizeIgnoreRule(rule), 'node_modules');
  assert.equal(isIgnoredByPolicy('web/node_modules/x/index.js', ['node_modules/']), 'node_modules');
  assert.equal(isIgnoredByPolicy('dist/app.js', ['./dist']), 'dist');
  assert.equal(isIgnoredByPolicy('src/app.js', ['./dist', '']), null);
  assert.equal(acceptedPath('build/out.js', { ...defaultPolicy, ignorePaths: ['build/'] }), false);
  assert.equal(acceptedPath('src/out.js', { ...defaultPolicy, ignorePaths: ['build/'] }), true);
  const result = await ingestEntries([{ path: 'dist/bundle.js', text: 'x' }, { path: 'src/a.js', text: 'export const a = 1;' }], { policy: { ignorePaths: ['dist/'] } });
  assert.deepEqual(result.files.map(f => f.path), ['src/a.js']);
});

test('a directory path with a trailing slash is not reported as normalized', () => {
  assert.deepEqual(normalizePath('src/lib/').warnings, []);
  assert.equal(normalizePath('src//lib/').warnings.length, 1);
});

test('SARIF messages read as sentences without doubled or dangling periods', () => {
  const base = { rule: 'R', severity: 'high', category: 'quality', verification: 'potential', confidence: 'medium', analyzers: ['x'], file: 'a.js', line: 1, column: 1 };
  const sarif = reportSarif({ engineVersion: 't', coverage: { verdict: { state: 'ok' }, ratios: [] }, findings: [{ ...base, id: '1', title: 'Title ends here.', rootCause: 'Because of this' }, { ...base, id: '2', title: 'No cause', rootCause: '' }] });
  assert.deepEqual(sarif.runs[0].results.map(r => r.message.text), ['Title ends here. Because of this.', 'No cause.']);
});

test('searching findings for "null" does not match project-level findings', () => {
  const list = [{ title: 'Missing license', rule: 'NO_LICENSE', rootCause: 'none', file: null, id: 'p1', severity: 'low', category: 'quality', verification: 'potential', analyzers: ['x'] }];
  assert.equal(filterFindings(list, { search: 'null' }).length, 0);
  assert.equal(filterFindings(list, { search: 'license' }).length, 1);
});
