import { makeProfile, prefs, launch, chrome, PRELUDE } from "./sw.mjs";
import { openSmartWindow, ask } from "./turns.mjs";
import { writeFileSync, mkdirSync } from "node:fs";
const out = process.argv[2]; mkdirSync(out, { recursive: true });
const { child, bidi } = await launch(makeProfile(out + "/profile", prefs({ model: process.env.MODEL ?? "gpt-oss:20b" })), out + "/firefox.log");
const state = () => chrome(bidi, `${PRELUDE}
  const side = win.document.getElementById(AIWindowUI.BROWSER_ID);
  const el = side && AIWindowUI.findAiWindow(side);
  return { sideExists: !!side, sideVisible: side?.checkVisibility?.(), sideURL: side?.currentURI?.spec, elFound: !!el, conv: el?.conversationId, msgs: el?.conversation?.messages?.length,
    roles: (el?.conversation?.messages ?? []).map(m => m.role + ":" + JSON.stringify(m.content?.body ?? m.content).slice(0, 90)),
    tabs: win.gBrowser.tabs.map(t => t.linkedBrowser.currentURI.spec), attr: side?.getAttribute("data-continue-streaming") };`);
try {
  await openSmartWindow(bidi);
  await ask(bidi, process.env.PROMPT);
  for (let i = 0; i < 12; i++) { await new Promise(r => setTimeout(r, 10000)); const s = await state(); console.log(i * 10 + 10, "s", JSON.stringify(s).slice(0, 900)); }
  const tree = await bidi.send("browsingContext.getTree", { "moz:scope": "chrome" });
  const ctx = tree.contexts.find(c => c.url === "chrome://browser/content/browser.xhtml");
  const { data } = await bidi.send("browsingContext.captureScreenshot", { context: ctx.context });
  writeFileSync(out + "/window.png", Buffer.from(data, "base64"));
} finally { bidi.close(); child.kill(); }
