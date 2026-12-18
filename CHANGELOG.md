# Changelog

## Unreleased — reliability, accessibility and polish pass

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
