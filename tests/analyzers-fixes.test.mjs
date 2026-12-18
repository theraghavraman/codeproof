// Regression tests for analyzer false positives/negatives confirmed in review.
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from '../docs/vendor/typescript.mjs';
import { analyzeJsFile } from '../docs/assets/engine/js-rules.mjs';
import { analyzePythonFile, outlinePython, tokenizePython } from '../docs/assets/engine/python.mjs';
import { analyzeGenericFile } from '../docs/assets/engine/generic.mjs';
import { jsonError, satisfies, parsePyprojectDependencies, parseRequirements, analyzeConfigFile } from '../docs/assets/engine/config.mjs';
import { isNodeBuiltin } from '../docs/assets/engine/catalog.mjs';
import { isSensitiveName } from '../docs/assets/engine/util.mjs';
import { findPatches, applyPatch, analyzeWorkspace, dependencyEdges } from '../docs/assets/core.mjs';

const js = (content, path = 'a.js') => analyzeJsFile({ path, content, language: /\.tsx?$/.test(path) ? 'typescript' : 'javascript' }, { ts });
const jsRules = (content, path) => js(content, path).findings.map(f => f.rule);
const py = content => analyzePythonFile({ path: 'm.py', content });
const pyRules = content => py(content).findings.map(f => f.rule);
const gen = (path, language, content) => analyzeGenericFile({ path, language, content });

test('1: remove-console autofix only for standalone statements in a statement list', () => {
  const files = [{ path: 'src/a.js', language: 'javascript', content: "function save(debug, x) {\n  if (debug)\n    console.log(x);\n  persist(x);\n}\nfunction g(x) {\n  console.log(x); persist(x);\n}\nfunction h(x) {\n  console.log(x);\n  return x;\n}\nfunction k(d) {\n  if (d)\n    debugger;\n  return d;\n}\n" }];
  const patches = findPatches(files, analyzeWorkspace(files, { ts }).findings);
  assert.deepEqual(patches.map(p => p.line), [10]);
  const after = applyPatch(files, patches[0])[0].content;
  assert.match(after, /if \(debug\)\n    console\.log\(x\);\n  persist\(x\);/);
  assert.match(after, /console\.log\(x\); persist\(x\);/);
  assert.match(after, /function h\(x\) {\n  return x;/);
  // core keeps a textual guard even if a finding claims the autofix
  assert.deepEqual(findPatches(files, [{ id: 'x', file: 'src/a.js', line: 7, autofix: 'remove-console' }]), []);
});

test('2: command injection only for child_process exec, not RegExp.prototype.exec', () => {
  assert.ok(!jsRules("const { execFile } = require('child_process');\nfunction ver(out) { const m = /v(\\d+)/.exec(out); return m && m[1]; }\nmodule.exports = { ver };\n").includes('JS_COMMAND_INJECTION'));
  assert.ok(!jsRules("const cp = require('child_process');\nconst re = new RegExp('a');\nfunction f(s) { return re.exec(s + 'x'); }\n").includes('JS_COMMAND_INJECTION'));
  for (const src of [
    "const cp = require('child_process');\nfunction f(u) { cp.exec('ls ' + u); }\n",
    "const { exec } = require('child_process');\nfunction f(u) { exec(`ls ${u}`); }\n",
    "import { execSync as run } from 'node:child_process';\nexport function f(u) { run('ls ' + u); }\n",
    "import * as cp from 'child_process';\nexport function f(u) { cp.execSync('ls ' + u); }\n",
    "const util = require('util');\nconst exec = util.promisify(require('child_process').exec);\nasync function f(u) { await exec('ls ' + u); }\n",
  ]) assert.ok(jsRules(src).includes('JS_COMMAND_INJECTION'), src);
});

test('3: duplicate case/condition/branches compare structure, not whitespace-stripped text', () => {
  assert.ok(!jsRules("function k(ch) {\n  switch (ch) {\n    case ' ': return 'space';\n    case '': return 'empty';\n  }\n}\n").includes('JS_DUPLICATE_CASE'));
  assert.ok(!jsRules("function g(s) {\n  if (s === 'New York') return 1;\n  else if (s === 'NewYork') return 2;\n}\n").includes('JS_DUPLICATE_CONDITION'));
  assert.ok(!jsRules("function h(x) { let m; if (x) { m = 'a b'; } else { m = 'ab'; } return m; }\n").includes('JS_IDENTICAL_BRANCHES'));
  assert.ok(jsRules("function k(ch) {\n  switch (ch) {\n    case 'a': return 1;\n    case \"a\": return 2;\n  }\n}\n").includes('JS_DUPLICATE_CASE'));
  assert.ok(jsRules("function g(a) {\n  if (a === 1) return 1;\n  else if (a  ===  1) return 2;\n}\n").includes('JS_DUPLICATE_CONDITION'));
  assert.ok(jsRules("function h(x) { let m; if (x) { m = 'a b'; } else {\n  m = 'a b';\n} return m; }\n").includes('JS_IDENTICAL_BRANCHES'));
  assert.ok(jsRules("function g(a: number) {\n  if (a > 1n as any) return 1;\n  else if (a > 1n as any) return 2;\n}\n", 'g.ts').includes('JS_DUPLICATE_CONDITION'));
  assert.ok(jsRules("function f(a) { for (let i = 0; i <= a.length; i++) { use(a[i]); } }\n").includes('JS_OFF_BY_ONE'));
});

test('6: TypeScript array destructuring exports are recorded', () => {
  const r = js("const pair: [number, number] = [1, 2];\nexport const [first, , second = 2, ...rest] = [...pair, 3];\nexport const { a, b: c, ...others } = { a: 1, b: 2, d: 3 };\n", 'm.ts');
  assert.deepEqual(new Set(r.exports.named), new Set(['first', 'second', 'rest', 'a', 'c', 'others']));
});

test('20/22: insecure random keys on identifier words, not substrings', () => {
  assert.ok(!jsRules("const authors = ['a', 'b'];\nconst author = authors[Math.floor(Math.random() * authors.length)];\n").includes('JS_INSECURE_RANDOM'));
  assert.ok(jsRules("const sessionToken = Math.random().toString(36);\n").includes('JS_INSECURE_RANDOM'));
  assert.ok(!pyRules('import random\nsession_count = random.randint(1, 3)\n').includes('PY_INSECURE_RANDOM'));
  assert.ok(pyRules('import random\nsession_id = random.getrandbits(64)\n').includes('PY_INSECURE_RANDOM'));
  for (const n of ['author', 'authorName', 'session_count', 'sessionTimeout', 'tokenizer', 'secretary']) assert.equal(isSensitiveName(n), false, n);
  for (const n of ['authToken', 'session_id', 'API_KEY', 'csrf', 'password', 'clientsecret', 'salt', 'resetCode']) assert.equal(isSensitiveName(n), true, n);
});

test('4: PY_DUPLICATE_DEF respects scopes and exclusive branches', () => {
  const dup = src => pyRules(src).filter(r => r === 'PY_DUPLICATE_DEF').length;
  assert.equal(dup('import sys\nif sys.version_info >= (3, 8):\n    def f():\n        return 1\nelse:\n    def f():\n        return 2\n'), 0);
  assert.equal(dup('try:\n    def parse(s):\n        return s\nexcept ImportError:\n    def parse(s):\n        return s\n'), 0);
  assert.equal(dup('def a():\n    def helper():\n        return 1\n    return helper()\n\ndef b():\n    def helper():\n        return 2\n    return helper()\n'), 0);
  assert.equal(dup('match x:\n    case 1:\n        def f():\n            pass\n    case _:\n        def f():\n            pass\n'), 0);
  assert.equal(dup('def f():\n    pass\ndef f():\n    pass\n'), 1);
  assert.equal(dup('def a():\n    def h():\n        pass\n    def h():\n        pass\n'), 1);
  assert.equal(dup('class A:\n    def m(self):\n        pass\n    def m(self):\n        pass\n'), 1);
  assert.equal(dup('if X:\n    def f():\n        pass\n    def f():\n        pass\n'), 1);
  assert.equal(dup('for a in b:\n    def f():\n        pass\nelse:\n    def f():\n        pass\n'), 1);
});

test('5/15: Python outline: chained and with-targets, one-line def return annotation', () => {
  const o = outlinePython({ path: 'm.py' }, tokenizePython('DEBUG = VERBOSE = False\nx, y = 1, 2\nz: int = 3\nd["k"] = 4\nitems[i] = 5\nwith open("cfg") as fh, lock as (p, q):\n    pass\nasync with ctx() as conn:\n    pass\ndef g() -> int: return 1\n'));
  for (const n of ['DEBUG', 'VERBOSE', 'x', 'y', 'z', 'fh', 'p', 'q', 'conn', 'g']) assert.ok(o.assignments.includes(n), n);
  for (const n of ['open', 'lock', 'ctx', 'd', 'items', 'i']) assert.ok(!o.assignments.includes(n), n);
  assert.equal(o.functions[0].returns, 'int');
});

test('11: Python 3.12 f-strings may nest the same quote', () => {
  assert.deepEqual(pyRules('lines = ["a", "b"]\nmsg = f"{"\\n".join(lines)}"\nw = f"{a!r:>{width}} {{lit}} {d[\'k\']} {x!=y}"\n'), []);
  assert.ok(pyRules('x = f"{a"\n').includes('PY_SYNTAX'));
});

test('12/13: invalid identifier characters and unexpected indent are syntax errors', () => {
  const r = py('x = \u201chello\u201d\ny = 3 \u2013 1\n');
  assert.ok(r.findings.some(f => f.rule === 'PY_SYNTAX' && /U\+201C/.test(f.rootCause)));
  assert.ok(r.findings.some(f => f.rule === 'PY_SYNTAX' && /U\+2013/.test(f.rootCause)));
  assert.deepEqual(pyRules('caf\u00e9 = 1\n\u03c0 = 3.14\n'), []);
  const u = py('x = 1\n    y = 2\n');
  assert.ok(u.findings.some(f => f.rule === 'PY_INDENTATION' && /unexpected indent/.test(f.rootCause) && f.line === 2));
  assert.equal(u.parse.ok, false);
  assert.ok(!pyRules('if x:\n    y = 2\n# c\n\nz = (1,\n      2)\n').includes('PY_INDENTATION'));
});

test('14: yaml.load with a positional safe loader is not flagged', () => {
  assert.ok(!pyRules('import yaml\ndata = yaml.load(f, yaml.SafeLoader)\n').includes('PY_YAML_LOAD'));
  assert.ok(!pyRules('import yaml\ndata = yaml.load(f, Loader=yaml.CSafeLoader)\n').includes('PY_YAML_LOAD'));
  assert.ok(pyRules('import yaml\ndata = yaml.load(f)\n').includes('PY_YAML_LOAD'));
  assert.ok(pyRules('import yaml\ndata = yaml.load(f, yaml.Loader)\n').includes('PY_YAML_LOAD'));
});

test('7/8: pyproject arrays and requirement environment markers', () => {
  const deps = parsePyprojectDependencies('[project]\nname = "x"\ndependencies = [\n  "requests[socks]>=2",\n  "numpy>=1; python_version >= \'3.8\'",  # "notadep"\n  "flask>=3",\n]\n[dependency-groups]\ntest = ["coverage", {include-group = "dev"}]\n');
  assert.deepEqual(deps.map(d => d.name), ['requests', 'numpy', 'flask', 'coverage']);
  assert.equal(deps[0].spec, '>=2');
  const reqs = parseRequirements('numpy==1.24.4; python_version < "3.9"\nnumpy==1.26.4; python_version >= "3.9"\n');
  assert.deepEqual(reqs.map(r => r.marker), ['python_version<"3.9"', 'python_version>="3.9"']);
  const conflicts = text => analyzeConfigFile({ path: 'requirements.txt', language: 'text', content: text }).findings.filter(f => f.rule === 'DEP_CONFLICT').length;
  assert.equal(conflicts('numpy==1.24.4; python_version < "3.9"\nnumpy==1.26.4; python_version >= "3.9"\n'), 0);
  assert.equal(conflicts('numpy==1.24.4\nnumpy==1.26.4\n'), 1);
});

test('9: semver follows node-semver semantics', () => {
  const cases = [['1.2.3', '>= 1.2.3', true], ['2.3.5', '1.2 - 2.3', true], ['2.4.0', '1.2 - 2.3', false], ['1.2.5', '<=1.2', true], ['1.3.0', '<=1.2', false],
    ['1.2.5', '>1.2', false], ['1.3.0', '>1.2', true], ['1.0.0-beta.10', '>=1.0.0-beta.2', true], ['1.0.0-10', '>1.0.0-9', true], ['1.0.0-alpha', '>1.0.0-9', true],
    ['1.0.0-rc.1', '>=1.0.0-rc.1.1', false], ['1.5.0', '>=1.0.0 <2.0.0', true], ['1.5.0-beta', '^1.2.0', false], ['0.0.4', '^0.0.3', false], ['1.1.9', '<1.2', true],
    ['1.2.3+build.5', '1.2.3', true], ['2.0.0', '1.0.0 - 2.0.0', true], ['1.0.0', 'foo', null]];
  for (const [v, r, e] of cases) assert.equal(satisfies(v, r), e, `${v} ${r}`);
});

test('10: prefix-only Node built-ins need node:', () => {
  for (const s of ['test', 'sqlite', 'sea', 'test/foo']) assert.equal(isNodeBuiltin(s), false, s);
  for (const s of ['node:test', 'node:sqlite', 'fs', 'fs/promises', 'process']) assert.equal(isNodeBuiltin(s), true, s);
});

test('21: strict JSON validator handles deep nesting without recursion', () => {
  assert.equal(jsonError('['.repeat(20000) + ']'.repeat(20000)), null);
  assert.equal(jsonError('{"a":'.repeat(5000) + '1' + '}'.repeat(5000)), null);
  assert.equal(jsonError('['.repeat(20000)).message, 'Unexpected end of JSON input');
  assert.equal(jsonError('{"a":1,}').message, 'Trailing comma is not allowed in JSON');
  assert.equal(jsonError('[1 2]').message, "Expected ',' or ']' after array element");
});

test('16/17/18: generic scanner: string-argument rules, comment imports, PHP/C# literals', () => {
  const risky = r => r.findings.filter(f => f.rule === 'NATIVE_RISKY_CALL').length;
  assert.equal(risky(gen('main.go', 'go', 'package main\nimport "os/exec"\nfunc f(u string) { exec.Command("sh", "-c", u).Run() }\n// exec.Command("sh")\n')), 1);
  assert.equal(risky(gen('main.rs', 'rust', 'use std::process::Command;\nfn f(u: &str) { Command::new("sh").arg("-c").arg(u).status(); }\n')), 1);
  assert.deepEqual(gen('A.java', 'java', '/*\nimport com.evil.Thing;\n*/\nimport java.util.List;\nclass A {}\n').imports.map(i => i.specifier), ['java.util.List']);
  assert.deepEqual(gen('a.c', 'c', '#include <stdio.h>\n/*\n#include "y.h"\n*/\nint main(void) { return 0; }\n').imports.map(i => i.specifier), ['<stdio.h>']);
  const balance = r => r.findings.filter(f => f.rule === 'DELIMITER_BALANCE').length;
  assert.equal(balance(gen('a.php', 'php', "<?php\n$s = <<<EOT\nDon't stop (\n  EOT;\n$t = <<<'N'\nit's\nN;\nfunction f() { return 1; }\n")), 0);
  assert.equal(balance(gen('a.php', 'php', "<?php\n#[Route(\n    '/x'\n)]\nfunction f() {}\n# a comment (\n")), 0);
  assert.equal(balance(gen('A.cs', 'csharp', 'class A {\n  string s = """\n    {"a": 1}\n    """;\n  string t = """"\n  has """ inside (\n  """";\n}\n')), 0);
  assert.equal(balance(gen('a.php', 'php', "<?php\n$s = <<<EOT\nDon't\n")), 1);
});

test('19: dependency edges resolve Python relative imports and JS directory indexes', () => {
  const edges = dependencyEdges({ 'pkg/main.py': ['.utils', '.', 'pkg.conf', 'os'], 'pkg/utils.py': [], 'pkg/__init__.py': [], 'pkg/conf.py': [], 'src/a.js': ['./lib', './b.js'], 'src/lib/index.js': [], 'src/b.ts': [] });
  const to = (from, i) => edges.filter(e => e.from === from)[i];
  assert.deepEqual(to('pkg/main.py', 0), { from: 'pkg/main.py', to: 'pkg/utils.py', kind: 'internal' });
  assert.equal(to('pkg/main.py', 1).to, 'pkg/__init__.py');
  assert.equal(to('pkg/main.py', 2).to, 'pkg/conf.py');
  assert.deepEqual(to('pkg/main.py', 3), { from: 'pkg/main.py', to: 'os', kind: 'external' });
  assert.deepEqual(to('src/a.js', 0), { from: 'src/a.js', to: 'src/lib/index.js', kind: 'internal' });
  assert.equal(to('src/a.js', 1).to, 'src/b.ts');
});
