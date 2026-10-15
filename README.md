# CodeProof

[![Checks](https://github.com/theraghavraman/codeproof/actions/workflows/checks.yml/badge.svg)](https://github.com/theraghavraman/codeproof/actions/workflows/checks.yml)

You paste in some JavaScript, TypeScript or Python, or drop in a ZIP of a project. CodeProof then checks it in your browser tab. It runs static checks, a TypeScript type check and an import graph, and it can run tests in a sandboxed iframe. Your code isn't uploaded anywhere.

Live: https://theraghavraman.github.io/codeproof/

## What it does

- JS/TS: parses the code, runs security and quality rules, and type-checks it with a bundled TypeScript compiler.
- Python: a quick static pass. For a full grammar check, or to actually run the code, it loads Pyodide on demand from this site (no CDN).
- Tests: you write expected values and edge cases, and it runs self-contained JS/TS functions against them in a sandboxed frame.
- Reports: exports JSON or Markdown. It can also give you a small kit that runs the static checks on pull requests.
- Other languages get a file inventory and basic static checks only.

It doesn't scan for CVEs. If you ask whether code was AI-written, it answers "inconclusive" rather than making up a percentage.

## Running it locally

Node 22+ and Python 3. There's no `npm install`.

```bash
git clone https://github.com/theraghavraman/codeproof.git
cd codeproof
node scripts/restore-vendor.mjs        # rebuild the bundled TypeScript compiler
node scripts/fetch-pinned-assets.mjs   # TS lib files + Pyodide, hash-checked
python3 -m http.server 8000 --directory docs
```

Then open http://localhost:8000.

Tests and the supply-chain checks:

```bash
node --test tests/*.test.mjs
node --test --test-concurrency=1 tests/e2e/browser.e2e.mjs   # needs Chrome; skipped if none
node scripts/generate-sbom.mjs --check
node scripts/audit-supply-chain.mjs
```

The Pages workflow runs these and then publishes `docs/`. Pushing a `v*` tag builds a release with checksums.

## Limits

- A browser iframe is not an OS sandbox, and it has no hard memory cap. Don't run hostile code that has real secrets in it.
- Static rules miss real problems and sometimes flag fine code. A clean report doesn't mean the code is safe.
- The SBOM (`sbom.cdx.json`) covers what's bundled here, not everything inside Pyodide.

## License

MIT. Third-party notices are in [docs/NOTICE.md](docs/NOTICE.md).
