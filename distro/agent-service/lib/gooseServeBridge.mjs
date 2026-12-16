import { register } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const GOOSE_SERVE_TS_PATH = path.join(REPO_ROOT, 'ui', 'desktop', 'src', 'gooseServe.ts');

let loaderRegistered = false;

function ensureLoaderRegistered() {
  if (loaderRegistered) return;
  loaderRegistered = true;
  register(pathToFileURL(path.join(__dirname, 'tsExtResolver.mjs')));
}

/**
 * Imports startGooseServe and buildLocalServeUrls straight from
 * ui/desktop/src/gooseServe.ts, instead of reimplementing the spawn /
 * readiness-poll / TLS-fingerprint-extraction logic here. gooseServe.ts has
 * no Electron imports (only node: builtins and a local diagnostics helper),
 * so it runs unmodified under plain `node`: Node 22+ strips TypeScript type
 * syntax by default, and the only other obstacle is gooseServe.ts's own
 * extensionless relative import, handled by tsExtResolver.mjs. This keeps
 * goose-serve startup behavior (TLS, fingerprint pinning via stdout, the
 * exact CLI args) as one piece of code shared with the desktop app, rather
 * than a second implementation that could drift from it.
 */
export async function importGooseServe() {
  ensureLoaderRegistered();
  return import(pathToFileURL(GOOSE_SERVE_TS_PATH).href);
}

export const GOOSE_SERVE_TS = GOOSE_SERVE_TS_PATH;
