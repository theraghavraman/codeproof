// Regression tests for user-interface fixes: toasts, scoped shortcuts, patch rollback, filters, manual runs,
// background scans, drag and drop, focus, and sandbox cancellation. The DOM is a small shim; the analysis
// worker runs in-process as in ui-scan.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { libsAvailable } from './helpers/scan-helpers.mjs';
import { scanView } from '../docs/assets/ui/scan-views.mjs';

// ---------------------------------------------------------------- DOM shim
const handlers = new Map();
const windowHandlers = new Map();
let renders = 0;
const root = {
  html: '',
  get innerHTML() { return this.html; },
  set innerHTML(v) { this.html = v; renders++; },
  addEventListener(type, cb) { handlers.set(type, [...(handlers.get(type) || []), cb]); },
};
const toastWrap = { children: [], append(d) { this.children.push(d); d.remove = () => { this.children = this.children.filter(x => x !== d); }; } };
const overlay = { hidden: true };
const els = new Map(); // id -> element stub; tests register the ones a code path reads
let focused = null;
const pageTitle = { id: 'page-title', focus() { focused = 'page-title'; } };
const store = new Map();
let confirmAnswer = true, confirmCalls = 0;
globalThis.document = {
  activeElement: null, title: '',
  body: { append() {}, appendChild() {} },
  querySelector: s => (s === '#app' ? root : s === '#toast-wrap' ? toastWrap : null),
  getElementById: id => (id === 'page-title' ? pageTitle : id === 'drop-overlay' ? overlay : els.get(id) || null),
  createElement: () => ({ setAttribute() {}, remove() {}, style: {} }),
};
globalThis.location = { hash: '' };
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
globalThis.window = { addEventListener(type, cb) { windowHandlers.set(type, [...(windowHandlers.get(type) || []), cb]); }, removeEventListener() {} };
globalThis.confirm = () => { confirmCalls++; return confirmAnswer; };
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => (String(url).startsWith('file:') ? new Response(await readFile(new URL(url))) : nativeFetch(url, init));
let app = null;
globalThis.self = { postMessage: msg => setTimeout(() => app?.onmessage?.({ data: structuredClone(msg) })) };
globalThis.Worker = class { constructor() { app = this; } postMessage(msg) { setTimeout(() => globalThis.self.onmessage({ data: structuredClone(msg) })); } terminate() {} };
await import('../docs/assets/analysis.worker.mjs');
await import('../docs/assets/app.mjs');

const node = (action, dataset = {}) => { const n = { dataset: { action, ...dataset }, classList: { contains: () => false } }; n.closest = () => n; return n; };
const click = async (action, dataset) => { for (const h of handlers.get('click')) await h({ target: node(action, dataset), preventDefault() {} }); };
const fire = async (type, target, extra = {}) => { for (const h of handlers.get(type) || []) await h({ target: { dataset: {}, getAttribute: () => null, ...target }, preventDefault() {}, ...extra }); };
const fireWindow = async (type, event) => { for (const h of windowHandlers.get(type) || []) await h(event); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const stored = () => JSON.parse(store.get('codeproof.state.v1'));
const html = () => root.innerHTML;

test('toasts live outside #app, so a later render does not destroy them', async () => {
  const index = await readFile(new URL('../docs/index.html', import.meta.url), 'utf8');
  const app = index.indexOf('<div id="app">'), wrap = index.indexOf('id="toast-wrap"');
  assert.ok(wrap > index.indexOf('</div>', app), 'static toast container follows #app');
  assert.match(index, /id="toast-wrap" aria-live="polite"/);
  assert.match(index, /<meta name="color-scheme" content="light dark"\/>/);
  assert.doesNotMatch(html(), /toast-wrap/, 'layout() no longer rebuilds the container');
  await click('navigate', { view: 'inspector' });
  await click('generate-for-active');
  const toast = toastWrap.children.at(-1);
  assert.match(toast.textContent, /Generated \d+ edge and property tests|already exist/);
  await click('navigate', { view: 'teams' });
  assert.ok(toastWrap.children.includes(toast), 'toast still mounted after navigation re-rendered #app');
});

test('navigation updates document.title and moves focus to the page heading', async () => {
  await click('navigate', { view: 'runner' });
  assert.equal(document.title, 'Execution Lab · CodeProof');
  assert.equal(focused, 'page-title');
  assert.match(html(), /<h1 class="page-title" id="page-title" tabindex="-1">Safe Execution Lab<\/h1>/);
});

test('Ctrl/Cmd+Enter only acts in the inspector and the Execution Lab', async () => {
  await click('navigate', { view: 'teams' });
  await fire('keydown', { id: 'policy-json', tagName: 'TEXTAREA' }, { key: 'Enter', ctrlKey: true });
  assert.match(html(), /Team Policies &amp; PR Checks|Team Policies & PR Checks/);
  await click('navigate', { view: 'scan' });
  await fire('keydown', { id: 'f-search', tagName: 'INPUT' }, { key: 'Enter', metaKey: true });
  assert.match(html(), /Project Scan/);
  assert.doesNotMatch(html(), /Safe Execution Lab/);
});

test('form drafts survive re-renders', async () => {
  await click('navigate', { view: 'teams' });
  const policy = { value: '' };
  els.set('policy-json', policy);
  await fire('input', { id: 'policy-json', value: '{"version": 1, "draft": true}' });
  await click('navigate', { view: 'workspace' });
  await click('navigate', { view: 'teams' });
  assert.equal(policy.value, '{"version": 1, "draft": true}');
  els.delete('policy-json');
});

test('"Roll back latest patch" restores only the patched file and asks before discarding its later edits', async () => {
  await fire('change', { id: 'persist-toggle', checked: true });
  await click('navigate', { view: 'tests' });
  for (const id of [...html().matchAll(/data-action="remove-test" data-id="([^"]+)"/g)].map(m => m[1])) await click('remove-test', { id });
  assert.match(html(), /aria-label="Delete test|No cases selected/);
  await click('navigate', { view: 'fixes' });
  const patchId = html().match(/data-action="apply-patch" data-id="([^"]+)"/)[1];
  const patched = html().match(/<p class="code-ref">([^:<]+):\d+<\/p>/)[1];
  const original = stored().files.find(f => f.path === patched).content;
  await click('apply-patch', { id: patchId });
  assert.match(html(), /undo-patch/);
  const other = stored().files.map(f => f.path).find(p => p !== patched);
  // Edit a different file, then roll back: the unrelated edit is kept, no confirmation needed.
  await click('navigate', { view: 'inspector' });
  await click('select-file', { path: other });
  await fire('input', { id: 'code-editor', value: '// MY IMPORTANT EDIT\n' });
  await click('navigate', { view: 'fixes' });
  confirmCalls = 0;
  await click('undo-patch');
  assert.equal(confirmCalls, 0);
  assert.equal(stored().files.find(f => f.path === other).content, '// MY IMPORTANT EDIT\n', 'later edit to another file kept');
  assert.equal(stored().files.find(f => f.path === patched).content, original, 'patched file restored');
  // Patch again, edit the patched file itself, decline the confirmation: nothing is discarded.
  await click('apply-patch', { id: html().match(/data-action="apply-patch" data-id="([^"]+)"/)[1] });
  await click('navigate', { view: 'inspector' });
  await click('select-file', { path: patched });
  await fire('input', { id: 'code-editor', value: '// 30 MINUTES OF WORK\n' });
  await click('navigate', { view: 'fixes' });
  confirmAnswer = false;
  await click('undo-patch');
  confirmAnswer = true;
  await sleep(450); // editor keystrokes are persisted debounced
  assert.equal(confirmCalls, 1, 'asked before discarding edits to the patched file');
  assert.equal(stored().files.find(f => f.path === patched).content, '// 30 MINUTES OF WORK\n');
  assert.match(html(), /undo-patch/, 'rollback still offered after declining');
  // Loading the demo workspace clears the stale snapshot.
  await click('navigate', { view: 'projects' });
  await click('reset-demo');
  await click('navigate', { view: 'fixes' });
  assert.doesNotMatch(html(), /undo-patch/);
});

test('editor keystrokes save to storage debounced, not on every key', async () => {
  await click('navigate', { view: 'inspector' });
  const before = store.get('codeproof.state.v1');
  await fire('input', { id: 'code-editor', value: 'function a() { return 1; }\n' });
  assert.equal(store.get('codeproof.state.v1'), before, 'not written synchronously');
  await sleep(450);
  assert.match(stored().files.find(f => f.path === stored().active).content, /return 1/);
});

test('manual executions stay out of the test-suite results', async () => {
  await click('navigate', { view: 'inspector' });
  await click('new-file');
  els.set('new-file-path', { value: 'src/tool.go' });
  await click('create-file');
  els.delete('new-file-path');
  await click('navigate', { view: 'runner' });
  els.set('run-function', { value: 'main' });
  els.set('run-args', { value: '[]' });
  await click('execute-one');
  els.delete('run-function'); els.delete('run-args');
  assert.match(html(), /static inspection only/, 'manual run shown under Last execution');
  await click('navigate', { view: 'tests' });
  assert.match(html(), /No test run yet/);
  assert.match(html(), /Results need rerun/);
  assert.match(html(), /<span class="muted small" id="run-progress" role="status" aria-live="polite">/);
});

test('inspector search updates the "N shown" count', async () => {
  await click('navigate', { view: 'inspector' });
  const count = { textContent: '' }, list = { innerHTML: '' };
  els.set('inspector-shown-count', count); els.set('finding-list', list);
  await fire('input', { id: 'finding-search', value: 'zzz-no-such-finding' });
  assert.equal(count.textContent, '0 shown');
  els.delete('inspector-shown-count'); els.delete('finding-list');
  await fire('input', { id: 'finding-search', value: '' });
});

test('jumping to a line uses the editor\'s computed line height', async () => {
  const editor = { value: Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n'), scrollTop: 0, focus() {}, setSelectionRange() {} };
  globalThis.getComputedStyle = () => ({ lineHeight: '30px' });
  els.set('code-editor', editor);
  await click('open-in-editor', { path: stored().files[0].path, line: '20' });
  await sleep(60);
  assert.equal(editor.scrollTop, (20 - 6) * 30);
  els.delete('code-editor');
  delete globalThis.getComputedStyle;
});

test('a coverage-tree file filter stays visible and clearable', () => {
  const f = { id: 'CP-1', title: 't', severity: 'high', verification: 'potential', category: 'logic', confidence: 'low', file: 'src/a.js', line: 1, rule: 'r', analyzers: ['x'] };
  const S = { files: [], dirtyAfterScan: new Set(), scanOptions: { js: true, python: true, budgetMs: 1000 }, ingestError: null, project: null, scan: { status: 'complete', phases: {}, result: { findings: [f], project: { name: 'p' }, generatedAt: 0, coverage: { verdict: { state: 'incomplete', message: 'm', reasons: [] } } } }, scanTab: 'findings', findingPage: 1, selectedFindingId: null, findingFilters: { severity: 'all', category: 'all', verification: 'all', file: 'src/clean.js', analyzer: 'all', search: '' } };
  const out = scanView(S, { pageHead: () => '' });
  const select = out.match(/<select[^>]*data-filter="file">([\s\S]*?)<\/select>/)[1];
  assert.match(select, /<option value="src\/clean\.js" selected>/);
  assert.match(out, /data-action="clear-finding-filters" data-prefix="f"/);
  assert.match(out, /<h3 id="fd-title" tabindex="-1">|Select a finding/);
  assert.doesNotMatch(out, /role="tree"|role="treeitem"|role="button"/);
});

test('files dropped anywhere are routed to the import, with a flicker-free overlay', async () => {
  const dt = { types: ['Files'], items: [], files: [] };
  let prevented = 0;
  const ev = () => ({ dataTransfer: dt, preventDefault() { prevented++; } });
  await fireWindow('dragenter', ev());
  await fireWindow('dragenter', ev()); // entering a child element
  assert.equal(overlay.hidden, false);
  await fireWindow('dragleave', ev());
  assert.equal(overlay.hidden, false, 'leaving a child does not hide the overlay');
  await fireWindow('dragover', ev());
  await fireWindow('dragleave', ev());
  assert.equal(overlay.hidden, true);
  prevented = 0;
  await fireWindow('dragover', ev());
  await fireWindow('drop', ev());
  assert.equal(prevented, 2, 'the browser never navigates to a dropped file');
  assert.equal(overlay.hidden, true);
  await click('navigate', { view: 'scan' });
  assert.match(html(), /Drop import failed/);
  const text = { types: ['text/plain'] };
  let textPrevented = false;
  await fireWindow('dragover', { dataTransfer: text, preventDefault() { textPrevented = true; } });
  assert.equal(textPrevented, false, 'ordinary text drags are left alone');
});

test('a scan running in the background does not re-render other views', { skip: libsAvailable ? false : 'TypeScript lib files not restored', timeout: 120000 }, async () => {
  await sleep(400); // let earlier live-inspector requests settle
  await click('navigate', { view: 'scan' });
  await fire('change', { id: 'opt-js', checked: false, tagName: 'INPUT' });
  await fire('change', { id: 'opt-python', checked: false, tagName: 'INPUT' });
  const run = click('start-scan');
  await click('navigate', { view: 'teams' });
  const start = renders;
  await run; // resolves when the scan has finished
  assert.equal(renders, start, 'no full render while the user is on another view');
  await click('navigate', { view: 'scan' });
  assert.match(html(), /Scan complete/);
});

test('cancelled sandbox jobs report status "cancelled" without a registration error', async () => {
  const { ProjectRuntime, sandboxContract } = await import('../docs/assets/sandbox.mjs');
  const listeners = [];
  const prevWindow = globalThis.window, prevDocument = globalThis.document;
  globalThis.window = { addEventListener: (t, cb) => listeners.push(cb), removeEventListener: (t, cb) => { const i = listeners.indexOf(cb); if (i >= 0) listeners.splice(i, 1); } };
  globalThis.document = {
    body: {
      appendChild(frame) {
        const contentWindow = {
          postMessage(data) {
            const send = payload => setTimeout(() => { for (const l of [...listeners]) l({ source: contentWindow, data: { signal: sandboxContract.signal, session: data.session, payload } }); });
            if (data.type === 'init') send({ type: 'connected' });
            // 'forward' (the job itself) never answers: it is still running when the user cancels.
          },
        };
        frame.contentWindow = contentWindow;
        setTimeout(() => { for (const l of [...listeners]) l({ source: contentWindow, data: { signal: sandboxContract.signal, type: 'booted' } }); });
      },
    },
    createElement: () => ({ setAttribute() {}, remove() {}, style: {} }),
  };
  try {
    const rt = new ProjectRuntime({ budgetMs: 60000 });
    const job = { id: 'j1', engine: 'js', type: 'tests', entry: 'test/a.test.js', deadlineMs: 20000 };
    const pending = rt.run({ jobs: [job], modules: {}, python: { files: {}, roots: [''] } });
    await sleep(80);
    rt.cancel();
    const started = Date.now();
    const out = await pending;
    assert.ok(Date.now() - started < 1000, 'cancel returns promptly');
    assert.equal(out.cancelled, true);
    assert.equal(out.results.length, 1);
    assert.equal(out.results[0].status, 'cancelled');
    assert.equal(out.results[0].registrationError, null);
  } finally {
    globalThis.window = prevWindow; globalThis.document = prevDocument;
  }
});

test('the code editor is not a keyboard trap, and ? lists the shortcuts', async () => {
  await click('navigate', { view: 'inspector' });
  const editor = { id: 'code-editor', tagName: 'TEXTAREA', value: 'x', selectionStart: 0, selectionEnd: 0, setRangeText() {}, dispatchEvent() {} };
  const press = async (key, target = editor) => { let prevented = false; await fire('keydown', target, { key, preventDefault() { prevented = true; } }); return prevented; };
  assert.equal(await press('Tab'), true, 'Tab indents inside the editor');
  await press('Escape');
  assert.equal(await press('Tab'), false, 'Esc then Tab moves focus out');
  assert.equal(await press('Tab'), true, 'the escape applies to one Tab only');
  await press('?', { id: '', tagName: 'BUTTON' });
  assert.match(html(), /role="dialog" aria-modal="true" aria-labelledby="shortcuts-title"/);
  assert.match(html(), /<div class="shell" inert>/, 'background is inert while the dialog is open');
  await press('Escape', { id: 'shortcuts-close', tagName: 'BUTTON' });
  assert.doesNotMatch(html(), /shortcuts-title/);
});
