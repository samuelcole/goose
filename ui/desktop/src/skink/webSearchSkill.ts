import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// goose offers its built-in skills only when no discovered skill has the same
// name, so this replaces goose's own web-search, which answers from search
// results out of sight. This one searches in the web pane instead, so the
// user sees it, and answers only from the page it opens there. Only the
// desktop app installs it (main.ts), into goose's shared config directory;
// a goose run from the command line against that same directory now gets
// this pane-only version too, with no shell fallback for when there's no
// pane (distro/web-panes.md).
export const WEB_SEARCH_SKILL = `---
name: web-search
description: Search the web by opening Google in the web pane with pages__webpane_open, then opening the best result and answering from that page.
metadata:
  managed-by: skink
---

# Web search

Open the search in the web pane, so the user sees it, instead of fetching it out of sight.

1. Call \`pages__webpane_open\` with \`https://www.google.com/search?udm=14&q=<query>\`, percent-encoded (spaces as \`+\`).
2. Open the result that answers the question. Never answer from the results page itself, or its AI-generated summary: open the source.
3. Read that page and answer from it, pointing at the passage.

If the page asks you to sign in, accept cookies, or solve a CAPTCHA, tell the user and stop. Don't try to get past it.

If \`pages__webpane_open\` isn't available, say you have no way to search the web right now.
`;

// Ours only when the frontmatter says so: a user's skill may quote the mark.
function isManagedBySkink(skill: string): boolean {
  const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(skill)?.[1] ?? '';
  return /^\s+managed-by: skink\s*$/m.test(frontmatter);
}

async function readIfPresent(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined;
    throw error;
  }
}

export type SkillInstallResult = 'installed' | 'updated' | 'unchanged' | 'kept-user-skill';

/** goose's config directory, resolved the way goose's `Paths` does. */
export function gooseConfigDir(
  env: { GOOSE_PATH_ROOT?: string; XDG_CONFIG_HOME?: string },
  platform: string,
  homedir: string
): string | undefined {
  const root = env.GOOSE_PATH_ROOT;
  if (root && path.isAbsolute(root)) return path.join(root, 'config');
  if (platform === 'win32') return undefined;
  const xdg = env.XDG_CONFIG_HOME;
  const base = xdg && path.isAbsolute(xdg) ? xdg : path.join(homedir, '.config');
  return path.join(base, 'goose');
}

export async function installWebSearchSkill(configDir: string): Promise<SkillInstallResult> {
  const file = path.join(configDir, 'skills', 'web-search', 'SKILL.md');
  const existing = await readIfPresent(file);
  if (existing === WEB_SEARCH_SKILL) return 'unchanged';
  if (existing !== undefined && !isManagedBySkink(existing)) return 'kept-user-skill';

  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(temp, WEB_SEARCH_SKILL);
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return existing === undefined ? 'installed' : 'updated';
}
