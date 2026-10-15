# Deploy CodeProof on GitHub Pages

The published site is the `docs/` folder. Before testing or publishing, the workflow:

- reconstructs the exact vendored TypeScript compiler from tracked, checksummed chunks;
- restores the TypeScript standard-library declarations and the Pyodide 0.28.3 core runtime from pinned npm tarballs, verified by sha512 integrity and per-file SHA-256;
- checks that `docs/sandbox/run.html` pins the current SHA-256 of its bootstrap script in its Content-Security-Policy.

1. Push the repository to the `main` branch.
2. In **Settings → Pages**, set **Source → GitHub Actions**.
3. In **Actions**, watch "Deploy CodeProof to GitHub Pages". The workflow runs unit tests and supply-chain checks before publishing.
4. Open the deployment URL reported by the workflow.

Typical URL: `https://YOUR-USERNAME.github.io/YOUR-REPO/`

No npm, frontend framework build, database or server environment variables are required. Locally, use Node.js 22+:

```bash
node scripts/restore-vendor.mjs
node scripts/fetch-pinned-assets.mjs
node scripts/build-sandbox-page.mjs --check
node --test tests/*.test.mjs
node --test --test-concurrency=1 tests/e2e/browser.e2e.mjs
node docs/integrations/cli.mjs
node scripts/generate-sbom.mjs --check
node scripts/audit-supply-chain.mjs
python3 -m http.server 8000 --directory docs
```

The browser environment is local-first. Every runtime asset, including Pyodide, is served from the same origin as the app; the application page's Content-Security-Policy only allows requests to that origin, and the sandbox page allows none. Untrusted code runs in an opaque-origin `<iframe sandbox="allow-scripts">` worker with deadlines. For genuinely hostile code, do **not** rely on browser iframe isolation as a hardened OS sandbox. For team integration, use Team & CI to download a portable workflow kit.

If you change the bootstrap script in `docs/assets/sandbox.mjs`, regenerate the sandbox page with `node scripts/build-sandbox-page.mjs`; the check step fails otherwise.

The authorship view is a secondary heuristic estimate. It defaults to Indeterminate and never produces a probability.

## Supply-chain checks

Before a tagged release, run the commands above. The `v*` release workflow creates a source archive, licence/SBOM attachments, SHA-256 checksums, and a GitHub build-provenance attestation. A DOI is available only after a release is actually archived by Zenodo.
