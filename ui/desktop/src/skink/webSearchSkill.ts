import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// goose offers its built-in skills only when no discovered skill has the same
// name, so this replaces goose's own web-search, which searches through the
// shell and answers from the results. This one searches with the pages
// server's search tool and answers only from the page it opens in the pane,
// so the user sees it; a results page goes in the pane only when it's the
// answer, or when search fails. Only the
// desktop app installs it (main.ts), into goose's shared config directory;
// a goose run from the command line against that same directory now gets
// this pane-only version too, with no shell fallback for when there's no
// pane (distro/web-panes.md).
export const WEB_SEARCH_SKILL = `---
name: web-search
description: Search the web with pages__web_search, then open the best result in the web pane with pages__webpane_open and answer from that page.
metadata:
  managed-by: skink
---

# Web search

1. Call \`pages__web_search\` with the query. It lists ranked results with their real addresses.
2. Open the result that answers the question with \`pages__webpane_open\`, so the user sees it. Never answer from the snippets alone: open the source.
3. Read that page and answer from it, pointing at the passage.

Open a search engine's results page in the pane only when the results themselves are what the user wants to see, or when \`pages__web_search\` fails: \`https://www.google.com/search?q=<query>\`, percent-encoded (spaces as \`+\`). If search failed, open the best result from there, and never answer from the results page itself or its AI-generated summary.

If a page asks you to sign in, accept cookies, or solve a CAPTCHA, tell the user and stop. Don't try to get past it.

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
