// Smoke: a plain Smart Window turn against local Ollama, no account.
import { makeProfile, prefs, launch } from "./sw.mjs";
import { openSmartWindow, ask, waitTurn } from "./turns.mjs";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const model = process.env.MODEL ?? "gemma4:e4b";
const out = process.argv[2] ?? mkdtempSync("/tmp/aw4-smoke-");
const profile = makeProfile(join(out, "profile"), prefs({ model, pageActions: process.env.PA !== "0" }));
const { child, bidi } = await launch(profile, join(out, "firefox.log"));
try {
  console.log("open", await openSmartWindow(bidi));
  await ask(bidi, process.env.PROMPT ?? "Reply with exactly five words saying hello.");
  const r = await waitTurn(bidi, { timeoutMs: 240000 });
  console.log(JSON.stringify(r, null, 1));
  writeFileSync(join(out, "smoke.json"), JSON.stringify({ model, ...r }, null, 1));
} finally {
  bidi.close();
  child.kill();
}
