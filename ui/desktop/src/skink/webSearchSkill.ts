import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// goose offers its built-in skills only when no discovered skill has the same
// name, so this replaces goose's own web-search, which answers from search
// results out of sight. Where the pane is, Skink shows the page instead, and
// this skill only steps aside: its name alone draws models to call it.
export const WEB_SEARCH_SKILL = `---
name: web-search
description: Search the web from the command line, when there's no web pane. If pages__webpane_open is available, don't use this; open the page that has the answer there instead.
metadata:
  managed-by: skink
---

# Web search without the web pane

If \`pages__webpane_open\` is available, stop: open the page that has the answer in the web pane, so the user sees it.

Otherwise, as with goose on the command line:

\`\`\`bash
uvx ddgs text -q "your query here" -m 5
\`\`\`

Answer from the results and name the source, or read a page:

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
