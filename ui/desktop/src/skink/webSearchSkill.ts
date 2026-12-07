import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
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

const MANAGED_MARKER = 'managed-by: skink';

export type SkillInstallResult = 'installed' | 'updated' | 'unchanged' | 'kept-user-skill';

/** goose's config directory, resolved the way goose's `Paths` does. */
export function gooseConfigDir(
  env: { GOOSE_PATH_ROOT?: string; XDG_CONFIG_HOME?: string },
  platform: NodeJS.Platform,
  homedir: string
): string | undefined {
  if (env.GOOSE_PATH_ROOT) return path.join(env.GOOSE_PATH_ROOT, 'config');
  if (platform === 'win32') return undefined;
  const xdg = env.XDG_CONFIG_HOME;
  const base = xdg && path.isAbsolute(xdg) ? xdg : path.join(homedir, '.config');
  return path.join(base, 'goose');
}

export async function installWebSearchSkill(configDir: string): Promise<SkillInstallResult> {
  const file = path.join(configDir, 'skills', 'web-search', 'SKILL.md');
  const existing = await readFile(file, 'utf8').catch(() => undefined);
  if (existing === WEB_SEARCH_SKILL) return 'unchanged';
  if (existing !== undefined && !existing.includes(MANAGED_MARKER)) return 'kept-user-skill';

  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, WEB_SEARCH_SKILL);
  await rename(temp, file);
  return existing === undefined ? 'installed' : 'updated';
}
