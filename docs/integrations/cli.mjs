#!/usr/bin/env node
/** Portable static PR audit built on the CodeProof engine. It parses, type-checks and analyzes cross-file
 * integration, but never executes repository code and makes no network requests. Node 22+, no npm install.
 * Layouts: integration kit (.codeproof/cli.mjs + engine/ + typescript.cjs + typescript-lib/) or this
 * repository (docs/integrations/cli.mjs + ../assets/engine + ../vendor). */
import { readdir, readFile, writeFile, lstat, appendFile } from 'node:fs/promises';
import { join, relative, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Exit codes: 0 gate passed, 1 gate failed (policy-blocking findings or nothing analyzed), 2 tool or configuration error.
const fail = (message, error) => { console.error(`CodeProof error: ${message}${error ? `\n${error?.stack || error}` : ''}`); process.exit(2); };
process.on('uncaughtException', e => fail('the audit crashed; no verdict was produced.', e));
process.on('unhandledRejection', e => fail('the audit crashed; no verdict was produced.', e));

const here = dirname(fileURLToPath(import.meta.url));
const exists = async p => Boolean(await lstat(p).catch(() => null));
const firstExisting = async list => { for (const p of list) if (await exists(p)) return p; return null; };
const engineDir = await firstExisting([join(here, 'engine'), join(here, '../assets/engine')]);
if (!engineDir) { console.error('CodeProof engine modules not found next to cli.mjs.'); process.exit(2); }
const engine = await import(pathToFileURL(join(engineDir, 'index.mjs')).href);
const tsPath = await firstExisting([join(here, 'typescript.cjs'), join(here, '../vendor/typescript.js'), join(here, 'typescript.js')]);
let ts = null, tsError = null;
try { ts = tsPath ? createRequire(import.meta.url)(tsPath) : null; if (!ts) tsError = 'TypeScript compiler not found'; } catch (e) { tsError = e.message; }
const libDir = await firstExisting([join(here, 'typescript-lib'), join(here, '../vendor/typescript-lib')]);

const root = process.cwd();
const defaults = { version: 1, maxFiles: 1000, maxFileBytes: 250000, failOnSeverity: 'critical', failOnParseError: true, ignorePaths: ['node_modules', '.git', 'dist', 'build', 'coverage', '.next', 'vendor', '__pycache__', '.venv', '.codeproof'] };
const int = (min, max) => v => Number.isSafeInteger(v) && v >= min && v <= max ? null : `must be an integer from ${min} to ${max}`;
const bool = v => (typeof v === 'boolean' ? null : 'must be true or false');
const POLICY_SCHEMA = {
  $schema: v => (typeof v === 'string' ? null : 'must be a string'),
  version: v => (v === 1 ? null : 'must be 1'),
  maxFiles: int(1, 5000),
  maxFileBytes: int(1000, 1_000_000),
  maxTotalBytes: int(1000, 500_000_000),
  failOnSeverity: v => (['critical', 'high', 'medium', 'low', 'info', 'off'].includes(v) ? null : 'must be one of critical, high, medium, low, info, off'),
  failOnParseError: bool,
  failOnIncomplete: bool,
  ignorePaths: v => (Array.isArray(v) && v.length <= 500 && v.every(x => typeof x === 'string' && x.trim() && x.length <= 256) ? null : 'must be an array of non-empty path strings'),
};
function validatePolicy(user) {
  if (!user || typeof user !== 'object' || Array.isArray(user)) return ['the policy must be a JSON object'];
  const errors = Object.keys(user).filter(k => !Object.hasOwn(POLICY_SCHEMA, k)).map(k => `unknown key "${k}"`);
  if (!Object.hasOwn(user, 'version')) errors.push('"version" is required');
  for (const [k, check] of Object.entries(POLICY_SCHEMA)) if (Object.hasOwn(user, k)) { const problem = check(user[k]); if (problem) errors.push(`"${k}" ${problem}`); }
  return errors;
}
let policy = structuredClone({ ...defaults, failOnIncomplete: false });
let policyText = null;
try { policyText = await readFile(join(root, '.codeproof-policy.json'), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') fail(`cannot read .codeproof-policy.json (${e.message}).`); }
if (policyText !== null) {
  let user;
  try { user = JSON.parse(policyText); } catch (e) { console.error(`Policy validation failed: .codeproof-policy.json is not valid JSON (${e.message}).`); process.exit(2); }
  const errors = validatePolicy(user);
  if (errors.length) { console.error(`Policy validation failed: ${errors.join('; ')}.`); process.exit(2); }
  policy = { ...policy, ...user };
}

// Walk the checkout without following symlinks; excluded directories are recorded, not read.
// Rules may be written as "dist", "dist/" or "./dist"; compare them in one form.
const ignoreRules = policy.ignorePaths.map(v => v.trim().split('\\').join('/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')).filter(Boolean);
const entries = [];
async function walk(dir) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const abs = join(dir, item.name), p = relative(root, abs).split('\\').join('/');
    if (item.isSymbolicLink()) { entries.push({ path: p, isSymlink: true, size: 0 }); continue; }
    if (item.isDirectory()) {
      if (ignoreRules.some(v => p === v || p.startsWith(v + '/') || p.split('/').includes(v))) { entries.push({ path: p + '/', isDirectory: true, size: 0 }); continue; }
      await walk(abs);
      continue;
    }
    if (!item.isFile()) continue;
    if (p === 'codeproof-report.json') { entries.push({ path: p, size: 0, rejectReason: 'CodeProof\'s own report output from a previous run; not analyzed.' }); continue; }
    const stats = await lstat(abs);
    entries.push({ path: p, size: stats.size, read: () => readFile(abs) });
  }
}
await walk(root);
entries.sort((a, b) => a.path.localeCompare(b.path));
const project = await engine.ingestEntries(entries, { policy, source: 'repository checkout' });
const scan = await engine.scanProject({ ...project, name: engine.projectNameFrom(project.files, relative(dirname(root), root) || 'repository') }, {
  ts, policy, runtimeOptions: { enableJs: false, enablePython: false },
  loadTsLibs: libDir ? names => engine.loadLibClosure(names, n => readFile(join(libDir, n), 'utf8').catch(() => null)) : null,
});
if (tsError) scan.diagnostics.push({ stage: 'TypeScript compiler', scope: 'project', origin: 'environment', message: tsError, alternatives: 'Parsing and integration checks ran.', action: 'Restore the compiler asset.' });

const SEV = ['critical', 'high', 'medium', 'low', 'info'];
const threshold = SEV.indexOf(policy.failOnSeverity);
const blocking = scan.findings.filter(f => (policy.failOnParseError && f.category === 'syntax' && ['confirmed-static', 'high-confidence'].includes(f.verification)) || (threshold !== -1 && SEV.indexOf(f.severity) <= threshold && f.verification !== 'quality'));
const skipped = scan.coverage.files.skipped + scan.coverage.files.failedIngestion;
// A gate that analyzed nothing proves nothing: with files present, zero analyzed files always fails.
const present = entries.filter(e => !e.isDirectory && !e.isSymlink && !e.rejectReason).length;
const gateProblems = [];
if (present > 0 && project.files.length === 0) gateProblems.push(`none of the ${present} files in the checkout were analyzed (check maxFiles, maxFileBytes, maxTotalBytes and ignorePaths)`);
if (policy.failOnIncomplete && scan.coverage.verdict.incomplete) gateProblems.push('verification is incomplete and the policy sets failOnIncomplete');
const payload = {
  schema: 'codeproof.pr-audit.v2', version: engine.ENGINE_VERSION, time: new Date().toISOString(), policy,
  summary: { files: project.files.length, findings: scan.findings.length, blocking: blocking.length, skipped, defects: scan.coverage.findings.defects, verdict: scan.coverage.verdict.state, gateFailed: Boolean(blocking.length || gateProblems.length), gateProblems },
  verdict: scan.coverage.verdict,
  coverage: scan.coverage.ratios,
  analyzers: scan.analyzerRuns.map(a => ({ id: a.id, status: a.status, files: a.files, detail: a.detail })),
  diagnostics: scan.diagnostics,
  // Check membership on the original finding object; the destructured copy is never in `blocking`.
  findings: scan.findings.map(finding => { const { dedupeKey, tags, priority, ...f } = finding; return { ...f, blocking: blocking.includes(finding) }; }),
  execution: 'not performed (static PR audit only; repository code is never executed in CI by CodeProof)',
  authorship: 'not evaluated (secondary feature available in the web app)',
  limitations: scan.limitations,
};
await writeFile(join(root, 'codeproof-report.json'), JSON.stringify(payload, null, 2), 'utf8');
console.log(`CodeProof: ${project.files.length} files, ${scan.findings.length} findings, ${blocking.length} policy-blocking, ${skipped} skipped.`);
console.log(`Verdict: ${scan.coverage.verdict.message}`);
// GitHub workflow-command escaping: data escapes % CR LF; property values additionally escape : and ,.
const escData = s => String(s ?? '').replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escProp = s => escData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
for (const problem of gateProblems) console.log(`::error title=${escProp('CodeProof gate')}::${escData(problem)}`);
for (const f of scan.findings.slice(0, 200)) {
  const message = `${f.rule}: ${f.title} [${f.verification}] — ${f.remediation || f.rootCause}`.slice(0, 500);
  console.log(`::${blocking.includes(f) ? 'error' : 'warning'} ${f.file ? `file=${escProp(f.file)},line=${Number(f.line) || 1},` : ''}title=${escProp(`CodeProof ${f.severity}`)}::${escData(message)}`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  await appendFile(process.env.GITHUB_STEP_SUMMARY, `## CodeProof static PR audit\n\n${scan.coverage.verdict.message}\n\n| Measure | Covered |\n|---|---|\n${scan.coverage.ratios.map(r => `| ${r.label} | ${r.numerator}/${r.denominator} |`).join('\n')}\n\n- Files: ${project.files.length} (skipped ${skipped})\n- Findings: ${scan.findings.length}\n- Blocking: ${blocking.length}\n- Repository code executed: **No**\n\nDetailed JSON is in the workflow artifact.\n`);
}
if (gateProblems.length) console.error(`CodeProof gate failed: ${gateProblems.join('; ')}.`);
if (blocking.length || gateProblems.length) process.exitCode = 1;
