# Third-party notices

CodeProof includes the following runtime components. Their source and versions are pinned; bundled copies are checked by the supply-chain audit.

## TypeScript compiler 5.8.3
- Source: https://github.com/microsoft/TypeScript
- Licence: Apache-2.0
- Runtime assets: `docs/vendor/typescript.js`, its ES-module wrapper `docs/vendor/typescript.mjs`, `docs/integrations/typescript.cjs`, and the standard-library declarations in `docs/vendor/typescript-lib/`
- The reconstructed compiler is checked against a SHA-256 digest in `scripts/restore-vendor.mjs`. The library declarations are restored from `typescript-5.8.3.tgz` by `scripts/fetch-pinned-assets.mjs` and checked against `scripts/pinned-assets.json`.
- Licence: [docs/vendor/LICENSE.typescript.txt](vendor/LICENSE.typescript.txt)

## Acorn 8.15.0
- Source: https://github.com/acornjs/acorn
- Licence: MIT
- Runtime asset: `docs/assets/acorn.mjs`, also copied into the portable CI kit.
- Licence: [docs/vendor/LICENSE.acorn.txt](vendor/LICENSE.acorn.txt)

## JSZip 3.10.1
- Source: https://github.com/Stuk/jszip
- Licence: MIT
- Runtime asset: `docs/vendor/jszip.min.js`
- Licence: [docs/vendor/LICENSE.jszip.txt](vendor/LICENSE.jszip.txt)

## Pyodide 0.28.3 (deployed with the site, loaded on demand)
- Source: https://github.com/pyodide/pyodide (release https://pyodide.org/en/0.28.3/)
- Licence: MPL-2.0 (https://github.com/pyodide/pyodide/blob/0.28.3/LICENSE); the CPython 3.13 interpreter and standard library it contains are under the PSF-2.0 licence.
- Runtime assets: `docs/vendor/pyodide/` (`pyodide.js`, `pyodide.asm.js`, `pyodide.asm.wasm`, `python_stdlib.zip`, `pyodide-lock.json`), restored from `pyodide-0.28.3.tgz` by `scripts/fetch-pinned-assets.mjs`. Each file is checked against `scripts/pinned-assets.json` at build time and again in the browser before the runtime starts.
- Nothing is loaded from a CDN. Additional Pyodide packages are not deployed. The SBOM records Pyodide as one component (with the tarball's SHA-512), not every component bundled inside it.

Project code is MIT-licensed; see [LICENSE](../LICENSE).
