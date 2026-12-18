# Changelog

## Unreleased — reliability, accessibility and polish pass

### CI report
- `codeproof-report.json` now sets `blocking: true` on the findings that failed the gate. Before, every finding said `blocking: false` even when `summary.blocking` was above zero and the CLI exited 1.

### Second polish pass
- Dark mode: the top bar now uses the theme's `--topbar` colour instead of staying white (Safari gets the prefixed blur too).
- Test runs no longer reuse stale compiled code after a same-length edit in the middle of a file (the cache key now hashes the full source).
- `ignorePaths` rules written as `dist/`, `./dist` or with backslashes now match in the browser scan, folder drops, the live inspector and the CI CLI.
- Directory paths with a trailing slash no longer get a spurious "Path was normalized" warning.
- SARIF messages read as one sentence: no `Title. ` with an empty cause, no doubled periods.
- Searching findings for "null" no longer matches project-level findings; project-level findings show "Project" instead of `null:null`.
- Short secrets reveal at most two characters when masked.
- The downloaded `CODEPROOF-INTEGRATION.md` note on missing TypeScript libs now has real line breaks instead of literal `\n`.
- Fewer false positives: async callbacks to `.map()`/`.filter()` (they always return a promise), `typeof x > "u"` minifier idioms, `<= length` loops whose body checks the last index on purpose, and documentation placeholders after a `BEGIN PRIVATE KEY` header.
- Page labels: roadmap "MVP 01…05" eyebrows replaced with "Verify · …" and "Scale · …"; the evidence page is titled "Evidence Reports" to match the sidebar.
- New regression tests in `tests/polish.test.mjs`.

### Analyzers
- Console/debugger autofix only offered where removing the line can't change behaviour (no more `if` swallowing the next statement, no more deleting a second statement on the same line).
- `JS_COMMAND_INJECTION` only fires on real `child_process` bindings (aliases, destructuring and promisify included), not on `RegExp.prototype.exec`.
- Duplicate case / condition / identical-branch checks compare AST shapes, so `'New York'` and `'NewYork'` are no longer "duplicates".
- Python: chained, tuple and annotated assignments and `with … as` targets recorded correctly; scope-aware duplicate-def checks; Python 3.12+ f-strings; smart quotes and unexpected indents reported like CPython; positional `yaml.SafeLoader` accepted; one-line `def … -> T:` annotations.
- Semver rewritten to node-semver rules (spaces after operators, partial versions, hyphen ranges, prerelease ordering).
- PEP 508 parsing for requirements and `pyproject.toml` (extras, markers); environment-marker splits no longer reported as conflicts.
- Generic scanner: PHP heredoc/nowdoc and `#[...]` attributes, C# 11 raw strings, Go/Rust shell rules now match, commented-out imports ignored.
- `node:`-only built-ins (`test`, `sqlite`, `sea`), word-aware sensitive-name detection for insecure-random rules, non-recursive JSON validator.

### Project scan
- Import resolution: tsconfig `paths` (longest prefix first, `"*"` fallback), URL/scheme imports, `.js` → `.d.ts`, trailing-slash directory imports, `public/` assets, Python relative imports beyond the top-level package, Python absolute-import roots.
- Cycle findings always describe a real path.
- Re-finalising a scan is pure; cancelled sandbox jobs are reported as cancelled, not as high-severity failures.
- ZIP overlap (zip-bomb) check can't be bypassed with zero-length entries.
- SARIF URIs percent-encoded; Markdown report escapes untrusted text.
- CLI: crashes exit 2, policy keys validated, gate fails when nothing was analyzed, optional `failOnIncomplete`, correctly escaped GitHub annotations.

### Interface
- Toasts persist across re-renders; test-run progress updates live; manual runs no longer change suite counts.
- Background scans no longer wipe form drafts, open sections or scroll position.
- Safer rollback, scoped Ctrl/Cmd+Enter, visible and clearable file filter, accurate "jump to line", drop files anywhere.
- Accessibility: focus restored after renders, headings focused on navigation, per-view page titles, no editor keyboard trap (Esc then Tab), proper modal focus handling, labelled icon buttons, WCAG AA contrast throughout, reduced-motion support.
- Phones: storage opt-in reachable, KPI tiles and search fit 360 px screens, scroll hint on the nav strip.
- Dark mode following the system setting, and shortcuts: `/` search, `Esc` clear filters, `?` shortcut list.
