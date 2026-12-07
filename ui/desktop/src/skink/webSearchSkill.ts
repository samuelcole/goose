import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// goose offers its built-in skills only when no discovered skill has the same
// name, so this replaces goose's own web-search, whose description pulls every
// web task out of the pane. Quick facts stay a cheap hidden search; anything
// the user would browse goes to the pane.
export const WEB_SEARCH_SKILL = `---
name: web-search
description: Look up a quick fact on the web (weather, opening hours, a date, a score) without opening a page. For anything the user would browse, such as reading, shopping, comparing, booking or an account, open the page in the web pane with pages__webpane_open instead.
metadata:
  managed-by: skink
---

# Web search

Use this for a quick fact the user only needs the answer to. For anything they would browse or take part in, open it in the web pane with \`pages__webpane_open\`, so they can watch.

## A quick fact

If you can run shell commands:

\`\`\`bash
uvx ddgs text -q "your query here" -m 5
\`\`\`

Answer from the results and name the source. If they don't settle it, open the best result in the web pane.

If you can't run shell commands, open a search engine's results page in the web pane, such as \`https://www.google.com/search?q=<query>\`, and read it with \`pages__webpane_read\`.

## Reading a page without the web pane

Only when \`pages__webpane_open\` isn't available:

\`\`\`bash
curl -sL --max-time 15 -A "Mozilla/5.0" "https://example.com" | uvx html2text --ignore-links | head -c 15000
\`\`\`

## Rules

- Quote search queries.
- Never send cookies or session tokens to a site.
- If a page shows a login wall or CAPTCHA, tell the user and stop.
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
