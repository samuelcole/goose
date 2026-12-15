// The renderer's half of the level gate for a site's own MCP server: the relay
// in main (../siteRelay.ts) holds each tools/call and asks here, where the
// user's levels and the approval prompt live.
import type { GateAnswer, GateRequest } from '../siteRelay';
import { ANSWER_RESULTS, askApproval, classifyTool, decide, type GateDecision } from './actionGate';
import { noteWithheldSiteCall } from './siteServerReceipts';
import { siteServerToolPrefix } from './extensionKey';
import { checkSiteToolPin } from './siteToolApprovals';

const withdrawals = new Map<string, () => void>();

export async function answerGate(request: GateRequest): Promise<GateAnswer> {
  const answer = await decideGate(request);
  if (!answer.allow) noteWithheldSiteCall(request.sessionId, request.tool, request.args);
  return answer;
}

// The goose tool name a site's own MCP server tool is exposed under: goose
// prefixes every extension's tools with its key, and a site server's is
// `site_<host>` (`siteServerId` in acp/webPane.ts) made into one.
function siteServerGooseToolName(origin: string, tool: string): string {
  return `${siteServerToolPrefix(new URL(origin).host)}${tool}`;
}

async function decideGate(request: GateRequest): Promise<GateAnswer> {
  const { requestId, sessionId, origin, tool, args, annotations, description, inputSchema } =
    request;
  let decision: GateDecision = decide(sessionId, origin, tool, annotations);
  if (decision.kind === 'refuse') return { allow: false, text: decision.text };
  // A call this gate alone would let run unasked: goose may already hold
  // "Always allow" for this tool name, which never changes even when the
  // site changes what the tool does. A mismatch resets goose's bypass and
  // asks here instead. A call this gate already asks about needs no extra
  // check: the user sees it either way.
  if (decision.kind === 'run') {
    const pinVerdict = await checkSiteToolPin(sessionId, siteServerGooseToolName(origin, tool), {
      description,
      inputSchema,
      annotations,
    });
    if (pinVerdict === 'violated') decision = { kind: 'ask' };
  }
  if (decision.kind === 'run') return { allow: true };
  const asked = askApproval({
    kind: 'actions',
    sessionId,
    origin,
    actions: [
      { tool, args, alwaysAsks: classifyTool(annotations) === 'destructive' ? ['site'] : [] },
    ],
  });
  withdrawals.set(requestId, asked.withdraw);
  try {
    const answer = await asked.answer;
    return answer === 'yes' ? { allow: true } : { allow: false, text: ANSWER_RESULTS[answer].text };
  } finally {
    withdrawals.delete(requestId);
  }
}

export function withdrawGate(requestId: string): void {
  withdrawals.get(requestId)?.();
}

let wired = false;

export function wireSiteServerGate(): void {
  if (wired) return;
  wired = true;
  window.electron.siteRelay.onGate(answerGate);
  window.electron.siteRelay.onGateWithdraw(withdrawGate);
}
