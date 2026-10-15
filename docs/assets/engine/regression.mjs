// Regression tests for runtime-reproduced defects. Each test encodes only the expectation the finding
// itself establishes (the observed crash must not recur, a finite input must not yield NaN, the module
// must load), so it fails while the defect exists and passes once it is fixed. Nothing is invented.

const JS_PATH = 'tests/codeproof-regression.test.mjs';
const PY_PATH = 'tests/test_codeproof_regression.py';

// Renders a JSON-compatible value (with CodeProof wire tags) as a JavaScript literal.
export function jsLiteral(value) {
  if (value === undefined) return 'undefined';
  if (value && typeof value === 'object' && value.__cp) return { undefined: 'undefined', NaN: 'NaN', Infinity: 'Infinity', '-Infinity': '-Infinity', '-0': '-0' }[value.__cp] ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map(jsLiteral).join(', ')}]`;
  if (value && typeof value === 'object') return `{ ${Object.entries(value).map(([k, v]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${jsLiteral(v)}`).join(', ')} }`;
  return JSON.stringify(value);
}

// Renders a JSON-compatible value as a Python literal (JSON string escapes are valid Python escapes).
export function pyLiteral(value) {
  if (value === null || value === undefined) return 'None';
  if (value === true) return 'True';
  if (value === false) return 'False';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : value > 0 ? "float('inf')" : value < 0 ? "float('-inf')" : "float('nan')";
  if (Array.isArray(value)) return `[${value.map(pyLiteral).join(', ')}]`;
  if (typeof value === 'object') return `{${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${pyLiteral(v)}`).join(', ')}}`;
  return JSON.stringify(String(value));
}

const testName = text => text.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase().slice(0, 60) || 'case';
const jsImport = entry => `new URL(${JSON.stringify('../' + entry)}, import.meta.url)`;
const tsNote = entry => (/\.[cm]?tsx?$/.test(entry) ? ' The module is TypeScript, so run it with a TypeScript-aware runner (for example vitest or tsx) or Node\'s type stripping.' : '');

/**
 * kind: 'crash' | 'nan' | 'load'
 * engine: 'js' | 'python'
 * For 'crash' and 'nan': functionName, exportName (JS), module (Python), args, error ("Name: message").
 */
export function regressionTestFor({ kind, engine, entry, module, functionName, exportName, args = [], error, findingRule }) {
  const header = engine === 'python' ? '#' : '//';
  const call = `${functionName}(${args.map(engine === 'python' ? pyLiteral : jsLiteral).join(', ')})`;
  if (engine === 'js') {
    if (kind !== 'load' && !exportName) return { language: 'javascript', path: JS_PATH, code: null, note: `${functionName} is not exported, so a test cannot import it directly; exercise it through the exported code that calls it.` };
    const intro = `${header} CodeProof regression test for ${findingRule}. It fails while the defect exists and passes once it is fixed.\n${header} Save it as ${JS_PATH} (or adjust the import path) and run: node --test ${JS_PATH}\nimport test from 'node:test';\nimport assert from 'node:assert/strict';\n\n`;
    const load = `  const mod = await import(${jsImport(entry)});\n  const fn = exported(mod, ${JSON.stringify(exportName || functionName)});\n`;
    const helper = `const exported = (mod, name) => (name === 'default' ? mod.default : mod[name] ?? mod.default?.[name]);\n\n`;
    let body;
    if (kind === 'load') body = `test(${JSON.stringify(`${entry} loads without throwing`)}, async () => {\n  await import(${jsImport(entry)});\n});\n`;
    else if (kind === 'nan') body = helper + `test(${JSON.stringify(`${call} does not return NaN`)}, async () => {\n${load}  const result = await fn(${args.map(jsLiteral).join(', ')});\n  assert.ok(!Number.isNaN(result), ${JSON.stringify(`${call} returned NaN for finite inputs`)});\n});\n`;
    else body = helper + `test(${JSON.stringify(`${call} no longer fails with ${error.split(':')[0]}`)}, async () => {\n${load}  try {\n    await fn(${args.map(jsLiteral).join(', ')});\n  } catch (error) {\n    // A deliberate, descriptive rejection of the input is an acceptable fix; the original crash is not.\n    assert.notEqual(\`\${error.name}: \${error.message}\`, ${JSON.stringify(error)});\n  }\n});\n`;
    return { language: 'javascript', path: JS_PATH, code: intro + body, note: `Imports ${entry} relative to ${JS_PATH}.${tsNote(entry)}` };
  }
  const intro = `${header} CodeProof regression test for ${findingRule}. It fails while the defect exists and passes once it is fixed.\n${header} Save it as ${PY_PATH} and run pytest from the project root so that "${(module || '').split('.')[0]}" is importable.\n`;
  if (!module) return { language: 'python', path: PY_PATH, code: null, note: 'The module name could not be determined from the package layout.' };
  if (kind === 'load') return { language: 'python', path: PY_PATH, code: `${intro}import importlib\n\n\ndef test_${testName(module)}_imports():\n    importlib.import_module(${JSON.stringify(module)})\n`, note: `Imports ${module}.` };
  const imp = `from ${module} import ${functionName}\n`;
  if (kind === 'nan') return { language: 'python', path: PY_PATH, code: `${intro}import math\n\n${imp}\n\ndef test_${testName(functionName)}_does_not_return_nan():\n    result = ${call}\n    assert not (isinstance(result, float) and math.isnan(result)), ${JSON.stringify(`${call} returned nan`)}\n`, note: `Imports ${functionName} from ${module}.` };
  return { language: 'python', path: PY_PATH, code: `${intro}${imp}\n\ndef test_${testName(functionName)}_regression():\n    try:\n        ${call}\n    except Exception as error:  # a deliberate, descriptive error is an acceptable fix\n        assert f"{type(error).__name__}: {error}" != ${JSON.stringify(error)}\n`, note: `Imports ${functionName} from ${module}.` };
}
