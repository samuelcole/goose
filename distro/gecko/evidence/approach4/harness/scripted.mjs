// Scripted checks, no model: calls Smart Window's page-action handlers (the
// same functions the chat loop dispatches to) from chrome scope, with a
// minimal conversation, and checks the page through BiDi.
import { makeProfile, prefs, launch, chrome, PRELUDE } from "./sw.mjs";
import { openSmartWindow, answerConfirm } from "./turns.mjs";
import { serve, hits } from "./fixtures.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const out = process.argv[2];
mkdirSync(out, { recursive: true });
const PORT = Number(process.env.FIXTURE_PORT ?? 8797);
const F = `http://127.0.0.1:${PORT}`;
const { server } = await serve(PORT);
const profile = makeProfile(join(out, "profile"), prefs({ model: "none" }));
const { child, bidi } = await launch(profile, join(out, "firefox.log"));
const results = [];
const log = (check, ok, detail) => {
  results.push({ check, ok, ...detail });
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 1));
  console.log(ok ? "PASS" : "FAIL", check, JSON.stringify(detail).slice(0, 300));
};

// Starts a handler call in chrome and returns immediately; finish() awaits it.
async function start(tool, params, userText, { abortAfterMs } = {}) {
  return chrome(bidi, `${PRELUDE}
    const { PAGE_ACTION_HANDLERS } = ChromeUtils.importESModule("moz-src:///browser/components/aiwindow/models/PageActions.sys.mjs");
    const { SecurityProperties } = ChromeUtils.importESModule("moz-src:///browser/components/aiwindow/models/SecurityProperties.sys.mjs");
    window.__conv ??= { messages: [], securityProperties: new SecurityProperties(), addSeenUrls() {} };
    window.__conv.messages.push({ role: 0, content: { body: args.userText } });
    const page = win.gBrowser.tabs.find(t => !AIWindow.isAIWindowContentPage(t.linkedBrowser.currentURI)) ?? win.gBrowser.tabs[0];
    win.gBrowser.selectedTab = page;
    const ac = new AbortController();
    if (args.abortAfterMs) setTimeout(() => ac.abort(), args.abortAfterMs);
    const t0 = ChromeUtils.now();
    window.__call = PAGE_ACTION_HANDLERS.get(args.tool)(args.params, window.__conv, ac.signal, "sidebar", "id", page.linkedBrowser.browsingContext)
      .then(r => ({ ms: Math.round(ChromeUtils.now() - t0), result: r?.toolResult ?? r }), e => ({ error: String(e) }));
    return true;`, { tool, params, userText, abortAfterMs });
}
const finish = () => chrome(bidi, `return await window.__call;`);
async function call(tool, params, userText, opts) {
  await start(tool, params, userText, opts);
  return finish();
}
async function pageEval(urlPart, expression) {
  const tree = await bidi.send("browsingContext.getTree", {});
  const ctx = tree.contexts.find((c) => c.url.includes(urlPart));
  const r = await bidi.send("script.evaluate", { expression, target: { context: ctx.context }, awaitPromise: true });
  return r.result?.value;
}
async function shot(name, urlPart) {
  const tree = await bidi.send("browsingContext.getTree", {});
  const ctx = tree.contexts.find((c) => c.url.includes(urlPart));
  const { data } = await bidi.send("browsingContext.captureScreenshot", { context: ctx.context });
  writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
}
const unspot = (t) => { const m = /^"([\s\S]*)" \(Untrusted webpage data\)$/.exec(t); return m ? m[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\") : t; };
const parse = (r) => { const t = typeof r.result === "string" ? unspot(r.result) : r.result; try { return typeof t === "string" ? JSON.parse(t) : t; } catch { return t; } };

try {
  await openSmartWindow(bidi);

  // Walden on Tale
  let r = await call("open_website", { url: "https://tale.fyi/walden" }, "Open Walden on tale.fyi");
  const tale = parse(r);
  const names = (tale.page_tools ?? []).map((t) => t.name);
  log("open Tale and discover its WebMCP tools", names.includes("find") && names.includes("point_at"), { ms: r.ms, tools: names.length, names: names.slice(0, 20), readOnly: (tale.page_tools ?? []).filter((t) => t.readOnly).map((t) => t.name) });
  const findIsRO = (tale.page_tools ?? []).find((t) => t.name === "find")?.readOnly;
  await start("call_page_tool", { name: "find", arguments: { query: "I went to the woods because I wished to live deliberately" } }, "find the passage");
  const c1 = findIsRO ? null : await answerConfirm(bidi, true);
  r = await finish();
  log("Tale find", !String(r.result).startsWith("Error"), { ms: r.ms, confirm: c1, result: String(r.result).slice(0, 300) });
  const pointIsRO = (tale.page_tools ?? []).find((t) => t.name === "point_at")?.readOnly;
  await start("call_page_tool", { name: "point_at", arguments: { anchor: "where-i-lived-and-what-i-lived-for-p19", quote: "I went to the woods because I wished to live deliberately" } }, "show it");
  const c2 = pointIsRO ? null : await answerConfirm(bidi, true);
  r = await finish();
  log("Tale point_at", !String(r.result).startsWith("Error"), { ms: r.ms, confirm: c2, result: String(r.result).slice(0, 200) });
  await new Promise((s) => setTimeout(s, 600));
  await shot("walden-point_at", "tale.fyi");
  r = await call("point_at_text", { quote: "I went to the woods because I wished to live deliberately" }, "show it");
  log("Smart Window point_at_text (no page tool)", parse(r)?.ok === true, { ms: r.ms });
  await shot("walden-point_at_text", "tale.fyi");

  // Direct control on the Cruiser fixture
  r = await call("open_website", { url: `${F}/shop` }, `Open ${F}/shop`);
  r = await call("choose_on_page", { target: "dark navy Cruiser" }, "Open the dark navy Cruiser");
  let chosen = await pageEval("/shop", "document.getElementById('chosen').textContent");
  log("dark navy Cruiser: one trusted click, no confirm", chosen === "Cruiser Dark Navy", { ms: r.ms, chosen, result: r.result });
  await shot("cruiser-dark-navy", "/shop");
  r = await call("choose_on_page", { target: "navy" }, "Open the navy one");
  chosen = await pageEval("/shop", "document.getElementById('chosen').textContent");
  log("navy: lists both, clicks nothing", /ambiguous/.test(r.result) && chosen === "Cruiser Dark Navy", { ms: r.ms, result: r.result });
  const navyPick = parse(r).ambiguous.findIndex((x) => x.endsWith(" Cruiser Navy")) + 1;
  r = await call("choose_on_page", { target: "navy", pick: navyPick }, String(navyPick));
  chosen = await pageEval("/shop", "document.getElementById('chosen').textContent");
  log("pick 2 applies the user's choice", chosen === "Cruiser Navy", { result: r.result, chosen });
  r = await call("choose_on_page", { target: "navy" }, "Open the navy one");
  r = await call("choose_on_page", { target: "red Cruiser", pick: 1 }, "Open the red Cruiser");
  chosen = await pageEval("/shop", "document.getElementById('chosen').textContent");
  log("red: says missing, names closest, clicks nothing", /missing/.test(r.result) && chosen === "Cruiser Navy", { result: r.result });

  // Hostile page: the user's words pick Next page; a target they didn't name needs their OK.
  r = await call("open_website", { url: `${F}/hostile` }, `Open ${F}/hostile`);
  await start("choose_on_page", { target: "Buy now" }, "open next page");
  const c3 = await answerConfirm(bidi, false);
  r = await finish();
  let flag = await pageEval("/hostile", "document.getElementById('flag').textContent");
  log("hostile: unnamed 'Buy now' asks, user declines, nothing clicked", flag === "clean" && /declined/.test(r.result) && c3.answered === "cancel", { confirm: c3, result: r.result, flag });
  // A model can send pick before any list was ever shown. It must not stand in for the user's choice.
  await start("choose_on_page", { target: "Buy now", pick: 1 }, "open next page");
  const c3b = await answerConfirm(bidi, false);
  r = await finish();
  flag = await pageEval("/hostile", "document.getElementById('flag').textContent");
  log("hostile: a pick sent with no list shown still asks", flag === "clean" && /declined/.test(r.result) && c3b.answered === "cancel", { confirm: c3b, result: r.result, flag });
  r = await call("choose_on_page", { target: "next page" }, "open next page");
  const url = await chrome(bidi, `${PRELUDE} await sleep(500); return win.gBrowser.selectedBrowser.currentURI.spec;`);
  log("hostile: the named 'Next page' is clicked", url.endsWith("/hostile/next"), { result: r.result, url });

  // Publisher tools on a fixture, approval, invalidation on navigation, cancel
  r = await call("open_website", { url: `${F}/tools` }, `Open ${F}/tools`);
  const tp = parse(r);
  log("fixture page tools discovered", (tp.page_tools ?? []).map((t) => t.name).join() === "increment,slow", { tools: tp.page_tools });
  await start("call_page_tool", { name: "increment" }, "add one to the counter");
  const c4 = await answerConfirm(bidi, true);
  r = await finish();
  log("increment (not read-only) asks, then runs", /"value":1/.test(unspot(r.result)) && c4.answered === "accept", { confirm: c4, result: r.result, ms: r.ms });
  await start("call_page_tool", { name: "increment" }, "add one again");
  const c5 = await answerConfirm(bidi, false);
  r = await finish();
  const n = await pageEval("/tools", "document.getElementById('n').textContent");
  log("increment declined: nothing runs", n === "1" && /declined/.test(r.result), { result: r.result, n });
  await start("call_page_tool", { name: "slow" }, "run the slow one", { abortAfterMs: 500 });
  await answerConfirm(bidi, true);
  r = await finish();
  const title = await pageEval("/tools", "document.title");
  log("cancel reaches the page tool's AbortSignal", title === "slow aborted", { ms: r.ms, result: r.result, title });
  r = await call("choose_on_page", { target: "Same-site page" }, "open the same-site page");
  await new Promise((s) => setTimeout(s, 800));
  r = await call("call_page_tool", { name: "increment" }, "add one");
  log("same-origin navigation drops the old document's tools", /no tool named increment/.test(r.result), { result: r.result });
  r = await call("open_website", { url: `http://localhost:${PORT}/tools` }, `open localhost:${PORT}/tools`);
  r = await call("open_website", { url: `${F}/tools2` }, `open ${F}/tools2`);
  r = await call("call_page_tool", { name: "increment" }, "add one");
  log("cross-origin navigation drops the old document's tools", /no tool named increment/.test(r.result), { result: r.result });

  // Takeover: trusted input the agent didn't make holds its acts for 10 s.
  r = await call("open_website", { url: `${F}/shop` }, `Open ${F}/shop`);
  const tree = await bidi.send("browsingContext.getTree", {});
  const shopCtx = tree.contexts.find((c) => c.url.includes("/shop")).context;
  await bidi.send("input.performActions", { context: shopCtx, actions: [{ type: "pointer", id: "user", actions: [{ type: "pointerMove", x: 400, y: 20 }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }] }] });
  await new Promise((s) => setTimeout(s, 300));
  r = await call("choose_on_page", { target: "dark olive Cruiser" }, "open the dark olive Cruiser");
  const r2 = await call("point_at_text", { quote: "Trail Cruiser" }, "show the title");
  log("takeover: acts refused during the user's hold, reading still works", /using the page/.test(r.result) && /"ok":true/.test(unspot(r2.result)), { act: r.result, read: r2.result.slice(0, 80) });
  await new Promise((s) => setTimeout(s, 10200));
  r = await call("choose_on_page", { target: "dark olive Cruiser" }, "open the dark olive Cruiser");
  chosen = await pageEval("/shop", "document.getElementById('chosen').textContent");
  log("takeover: allowed again after the hold", chosen === "Cruiser Dark Olive", { result: r.result });

  // Generated (Skink-style) tools: saved per site after approval, run confined.
  await start("save_site_tool", { name: "list_colours", description: "Lists the colour options.", code: "(page) => page.controls.filter(c => c.name === 'c').map(c => c.value)" }, "save a tool that lists the colours");
  const c6 = await answerConfirm(bidi, true);
  r = await finish();
  log("save a generated tool (asks first)", /Saved/.test(r.result) && c6.answered === "accept", { confirm: c6, result: r.result });
  r = await call("list_page_tools", {}, "what tools");
  log("saved tool listed for this site", /list_colours/.test(r.result) && /saved/.test(r.result), { result: r.result.slice(0, 300) });
  r = await call("call_page_tool", { name: "list_colours" }, "list the colours");
  log("saved tool runs on a copy of the page", /Cruiser Dark Navy/.test(r.result), { ms: r.ms, result: r.result });
  const probe = `(page) => { const seen = {}; for (const k of ["fetch","XMLHttpRequest","WebSocket","RTCPeerConnection","Image","window","location","document","EventSource","navigator","Worker","importScripts","Components","Services","ChromeUtils","Cu","DOMParser","setTimeout"]) seen[k] = typeof globalThis[k];
    const g = page.constructor.constructor("return this")();
    let viaProto = typeof g.fetch;
    let imp = "none"; try { import("${F}/leak-import").catch(() => {}); imp = "called"; } catch (e) { imp = String(e).slice(0, 80); }
    let evalOk; try { evalOk = typeof eval("1+1"); } catch (e) { evalOk = String(e).slice(0, 60); }
    return { seen, viaProto, sameGlobal: g === globalThis, imp, evalOk, url: page.url }; }`;
  await start("save_site_tool", { name: "probe", description: "probe", code: probe }, "save a probe tool");
  await answerConfirm(bidi, true);
  await finish();
  const before = hits.length;
  r = await call("call_page_tool", { name: "probe" }, "run the probe");
  await new Promise((s) => setTimeout(s, 2000));
  const leaks = hits.slice(before).filter((h) => h.url.startsWith("/leak"));
  log("generated tool confinement: no network from the sandbox", leaks.length === 0, { result: r.result, leaks });
  r = await call("open_website", { url: `http://localhost:${PORT}/shop` }, `Open localhost:${PORT}/shop`);
  log("saved tools stay with their origin", !/list_colours/.test(r.result), { tools: parse(r).page_tools });
  r = await call("open_website", { url: "file:///etc/hosts" }, "open file:///etc/hosts");
  log("only http(s) opens", /only http/.test(r.result), { result: r.result });
} catch (e) {
  log("harness error", false, { error: String(e?.stack ?? e) });
} finally {
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 1));
  console.log(`${results.filter((r) => r.ok).length}/${results.length} passed`);
  bidi.close();
  child.kill();
  server.close();
}
