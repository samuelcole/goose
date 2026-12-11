// distro/model-eval tests models against what Skink tells them: the pages
// tools, their instructions, the web-search skill override and the pane
// context. It reads a copy, so this fails when the copy falls behind the app.
// UPDATE_MODEL_EVAL=1 pnpm exec vitest run src/skink/modelEvalAgent.test.ts
// rewrites it.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PANE_TOOLS, webPaneContextText } from '../acp/webPane';
import { PAGES_INSTRUCTIONS } from '../pagesMcpServer';
import { WEB_SEARCH_SKILL } from './webSearchSkill';

const EVAL_DIR = path.resolve(__dirname, '../../../../distro/model-eval');
const AGENT_FILE = path.join(EVAL_DIR, 'skink-agent.json');

function currentAgent() {
  const { pages } = JSON.parse(readFileSync(path.join(EVAL_DIR, 'web.json'), 'utf8')) as {
    pages: Record<string, { title: string }>;
  };
  return {
    instructions: PAGES_INSTRUCTIONS,
    tools: PANE_TOOLS,
    webSearchSkill: WEB_SEARCH_SKILL,
    paneContext: Object.fromEntries(
      Object.entries(pages).map(([url, { title }]) => [
        url,
        webPaneContextText(new URL(url), title),
      ])
    ),
  };
}

describe('the model eval', () => {
  it("tests models against Skink's current tools and instructions", () => {
    const current = JSON.stringify(currentAgent(), null, 1) + '\n';
    if (process.env.UPDATE_MODEL_EVAL === '1') writeFileSync(AGENT_FILE, current);
    expect(existsSync(AGENT_FILE)).toBe(true);
    expect(readFileSync(AGENT_FILE, 'utf8')).toBe(current);
  });
});
