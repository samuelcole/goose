// The renderer's half of the level gate for a site's own MCP server: the relay
// in main (../siteRelay.ts) holds each tools/call and asks here, where the
// user's levels and the approval prompt live.
import type { GateAnswer, GateRequest } from '../siteRelay';
import { ANSWER_RESULTS, askApproval, classifyTool, decide } from './actionGate';
import { noteWithheldSiteCall } from './siteServerReceipts';

const withdrawals = new Map<string, () => void>();

export async function answerGate(request: GateRequest): Promise<GateAnswer> {
  const answer = await decideGate(request);
  if (!answer.allow) noteWithheldSiteCall(request.sessionId, request.tool, request.args);
  return answer;
}

async function decideGate(request: GateRequest): Promise<GateAnswer> {
  const { requestId, sessionId, origin, tool, args, annotations } = request;
  const decision = decide(sessionId, origin, tool, annotations);
  if (decision.kind === 'run') return { allow: true };
  if (decision.kind === 'refuse') return { allow: false, text: decision.text };
  const asked = askApproval({
    kind: 'actions',
    sessionId,
    origin,
    actions: [{ tool, args, destructive: classifyTool(annotations, tool) === 'destructive' }],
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
