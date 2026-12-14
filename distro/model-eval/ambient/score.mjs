// Scores reports from ui/desktop/src/skink/ambient/demo.ts (SKK-233).
//   node score.mjs <report.json>...   prints one row per run and a summary
// The checks are the ones PR #83 reported for its baseline.
import { readFileSync } from 'node:fs';

const pct = (xs, p) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

// Same reading as verdicts.ts: the object between the first { and the last }.
function surfaced(reply = '') {
  const a = reply.indexOf('{'), b = reply.lastIndexOf('}');
  try { return a >= 0 && b > a && JSON.parse(reply.slice(a, b + 1)).action === 'surface'; } catch { return false; }
}

function scoreRun(file) {
  const r = JSON.parse(readFileSync(file, 'utf8'));
  const iv = r.interventions;
  const live = iv.filter((i) => i.kind === 'recollection');
  const after = iv.filter((i) => i.kind === 'reflection');
  // Conversation ids carry their date (conv-fred-2026-12-03), so match by prefix.
  const is = (id, name) => typeof id === 'string' && id.startsWith(name);
  const cites = (i, pred) => i.sources.some((s) => pred(s.memory?.provenance ?? {}));
  const judges = r.log.filter((e) => e.step === 'judge');
  const reflects = r.log.filter((e) => e.step === 'reflect');
  return {
    file,
    recollection: live.some(
      (i) => is(i.conversationId, 'conv-livestream') && cites(i, (p) => is(p.conversation?.id, 'conv-fred'))
    ),
    reflection: after.some(
      (i) => is(i.conversationId, 'conv-livestream') && cites(i, (p) => p.chat_id === 'chat-2026-12-10-evening')
    ),
    reflectionAlsoFred: after.some(
      (i) => is(i.conversationId, 'conv-livestream') && cites(i, (p) => is(p.conversation?.id, 'conv-fred'))
    ),
    liveSilent: !live.some((i) => !is(i.conversationId, 'conv-livestream')),
    liveExtra: live.filter((i) => is(i.conversationId, 'conv-livestream')).length - 1,
    afterSilent: !after.some((i) => !is(i.conversationId, 'conv-livestream')),
    unrelatedCalls: new Set(r.log.filter((e) => e.step === 'conversation' && !is(e.id, 'conv-livestream')).map((e) => e.id)).size,
    falseReflections: after.filter((i) => !is(i.conversationId, 'conv-livestream')).map((i) => i.conversationId),
    falseLive: live.filter((i) => !is(i.conversationId, 'conv-livestream')).map((i) => i.conversationId),
    actions: r.gooseToolCalls + r.goosePermissionRequests,
    judgeMalformed: judges.filter((j) => j.verdict?.action === 'none' && j.reply && !/"action"\s*:\s*"none"/.test(j.reply)).length,
    judgeMs: judges.map((j) => j.ms),
    reflectMs: reflects.map((j) => j.ms),
    reasoningChars: judges.map((j) => j.reasoningChars ?? 0),
    thinkLeak: judges.some((j) => j.thinkTagInContent),
    // v2 only: surfaced by the model but dropped for ungrounded quotes, or by the check.
    ungrounded: reflects.filter((e) => e.prompt === 'v2' && e.grounded === 'none' && surfaced(e.reply)).length,
    checkBlocked: reflects.filter((e) => e.check && e.check.same === false).length,
    checkPassed: reflects.filter((e) => e.check && e.check.same === true).length,
    notes: iv.map((i) => `${i.kind}@${i.conversationId}: ${i.note}`),
  };
}

const runs = process.argv.slice(2).map(scoreRun);
const n = runs.length;
const count = (k) => `${runs.filter((r) => r[k]).length}/${n}`;
const all = (k) => runs.flatMap((r) => r[k]);
const summary = {
  runs: n,
  recollection: count('recollection'),
  reflection: count('reflection'),
  reflectionAlsoFred: count('reflectionAlsoFred'),
  unrelatedLiveSilence: count('liveSilent'),
  afterCallSilence: count('afterSilent'),
  // Every call but the livestream is unrelated; each is one chance to stay quiet.
  unrelatedCallsQuietAfter: `${runs.reduce((a, r) => a + r.unrelatedCalls - new Set(r.falseReflections).size, 0)}/${runs.reduce((a, r) => a + r.unrelatedCalls, 0)}`,
  unrelatedCallsQuietLive: `${runs.reduce((a, r) => a + r.unrelatedCalls - new Set(r.falseLive).size, 0)}/${runs.reduce((a, r) => a + r.unrelatedCalls, 0)}`,
  falseReflectionsByCall: runs.flatMap((r) => r.falseReflections).reduce((m, id) => ({ ...m, [id]: (m[id] ?? 0) + 1 }), {}),
  repeatedLiveNotes: runs.reduce((a, r) => a + Math.max(0, r.liveExtra), 0),
  ungroundedDropped: runs.reduce((a, r) => a + r.ungrounded, 0),
  checkBlocked: runs.reduce((a, r) => a + r.checkBlocked, 0),
  checkPassed: runs.reduce((a, r) => a + r.checkPassed, 0),
  hiddenTurnToolCalls: runs.reduce((a, r) => a + r.actions, 0),
  judgeMalformed: runs.reduce((a, r) => a + r.judgeMalformed, 0),
  thinkLeaks: runs.filter((r) => r.thinkLeak).length,
  judgeMs: { p50: pct(all('judgeMs'), 50), p90: pct(all('judgeMs'), 90), max: pct(all('judgeMs'), 100), n: all('judgeMs').length },
  reflectMs: { p50: pct(all('reflectMs'), 50), p90: pct(all('reflectMs'), 90), max: pct(all('reflectMs'), 100), n: all('reflectMs').length },
  judgeReasoningChars: { p50: pct(all('reasoningChars'), 50), max: pct(all('reasoningChars'), 100) },
};
for (const r of runs) console.log(JSON.stringify({ ...r, judgeMs: undefined, reflectMs: undefined, reasoningChars: undefined }));
console.log(JSON.stringify(summary, null, 2));
