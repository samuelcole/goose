import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * A module customization hook (registered by gooseServeBridge.mjs) that lets
 * plain `node` resolve gooseServe.ts's own extensionless relative import
 * (`./startupDiagnostics`) the way a bundler or ts-node would, instead of
 * ESM's normal "exact specifier" rule. Node 22+ already strips TypeScript's
 * type syntax from .ts files for free; this hook is the only other piece
 * needed to run ui/desktop/src/gooseServe.ts directly with no build step and
 * no new dependency. It only widens resolution for relative specifiers that
 * already failed to resolve as written, and only when a matching .ts file
 * actually exists next to the importer, so it can't silently redirect
 * anything else.
 */
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    if (specifier.startsWith('.') && context.parentURL) {
      const candidate = new URL(`${specifier}.ts`, context.parentURL);
      try {
        if (fs.existsSync(fileURLToPath(candidate))) {
          return nextResolve(`${specifier}.ts`, context);
        }
      } catch {
        // fall through to rethrow the original resolution error
      }
    }
    throw err;
  }
}
