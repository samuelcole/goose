// Approach B: Firefox's own window, restyled as Skink (tab strip and toolbars hidden), with the Skink panel.
// Each feature: a trusted click (or chrome action), wait, record what showed up
// (windows, open popups, the page's own log), then clear whatever opened.
const F = `http://127.0.0.1:${process.env.FEATURES_PORT ?? 8792}`;

// Close anything that isn't Skink's window and hide open popups, reporting what was there.
const CLEANUP = `
  const out = [];
  for (const w of [...Services.wm.getEnumerator(null)]) {
    const t = w.document.documentElement.getAttribute("windowtype");
    if (w.document !== browser.ownerDocument && t !== "skink:app") { out.push("window " + (t || w.location.href)); w.close(); }
  }
  for (const tab of gBrowser.tabs) {
    const box = tab.linkedBrowser.tabDialogBox;
    for (const m of box ? [box.getTabDialogManager(), box.getContentDialogManager()] : []) {
      for (const d of m._dialogs) out.push("tabdialog " + (d._frame?.contentDocument?.title || d._openedURL));
      m.abortDialogs();
    }
  }
  for (const p of document.querySelectorAll("panel, menupopup")) if (p.state === "open" || p.state === "showing") { out.push("popup " + (p.id || p.localName)); p.hidePopup(); }
  for (const p of agent.host.list()) if (p.tab !== String(browser.browserId)) { out.push("pane " + p.url); agent.host.close(p.tab); }
  agent.host.focus(String(browser.browserId));
  return out;`;
// Answer the open permission prompt as the user would: the main button, or the secondary one.
const ANSWER = (secondary) => `const panel = document.getElementById("notification-popup");
  const n = panel?.querySelector("popupnotification:not([hidden])");
  const seen = { panel: panel?.state, id: n?.id, label: n?.getAttribute("label"), button: n?.button?.label, secondary: n?.secondaryButton?.label };
  if (n) (${secondary} ? n.secondaryButton : n.button).click();
  await new Promise(r => setTimeout(r, 700));
  return seen;`;
const go = (path) => `browser.fixupAndLoadURIString(${JSON.stringify(F + path)}, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  await new Promise(r => setTimeout(r, 1500)); return browser.currentURI.spec;`;
// The screen is locked during these runs, so macOS reports the window as hidden and Gecko
// marks its pages inactive. Stand in for a visible, focused window before each feature.
const PREP = `gBrowser.selectedTab = gBrowser.getTabForBrowser(browser); window.focus(); browser.focus(); const was = browser.browsingContext.isActive; browser.docShellIsActive = true; return { wasActive: was, focused: Services.focus.activeWindow === window };`;
const feature = (name, o) => ({ feature: name, then: CLEANUP, prep: PREP, ...o });

export default [
  { check: "hide Firefox's toolbars", tool: "spike_chrome", args: { code: `const css = "#navigator-toolbox { visibility: collapse !important; }";
    window.windowUtils.loadSheetUsingURIString("data:text/css," + encodeURIComponent(css), window.windowUtils.AUTHOR_SHEET);
    await new Promise(r => setTimeout(r, 300)); return { toolboxHeight: document.getElementById("navigator-toolbox").getBoundingClientRect().height };` } },
  { check: "open features page", tool: "browser_tabs", args: { action: "open", url: `${F}/features` } },
  { focusLast: true },
  { feature: "focus window", code: `window.focus(); browser.focus(); await new Promise(r => setTimeout(r, 500)); return { activeWindow: Services.focus.activeWindow === window, focusedElement: document.activeElement?.localName };` },
  feature("alert", { click: "#alert" }),
  feature("confirm", { click: "#confirm" }),
  feature("prompt", { click: "#prompt" }),
  feature("select dropdown", { click: "#select" }),
  feature("date picker", { click: "#date", at: "right", then: `const p = document.getElementById("DateTimePickerPanel"); const r = { panel: Boolean(p), state: p?.state }; p?.hidePopup?.(); return r;` }),
  feature("geolocation permission", { click: "#geo", then: ANSWER(false) }),
  feature("notification permission", { click: "#notify", then: ANSWER(true) }),
  feature("camera permission", { click: "#camera", then: ANSWER(false) }),
  feature("camera in use mark", { click: "#camhold", then: `await new Promise(r => setTimeout(r, 1200)); return { tabSharing: gBrowser.selectedTab.getAttribute("sharing"), sharingState: browser.sharingState?.webRTC ?? null };` }),
  feature("camera released", { click: "#camstop", then: `await new Promise(r => setTimeout(r, 1200)); return { tabSharing: gBrowser.selectedTab.getAttribute("sharing"), sharingState: browser.sharingState?.webRTC ?? null };` }),
  feature("window.open popup", { click: "#popup" }),
  feature("target=_blank link", { click: "#blank" }),
  feature("sign-in popup (opener, postMessage, close)", { click: "#oauth", settle: 2500 }),
  feature("back to features", { code: go("/features") }),
  feature("context menu", { click: "#ctx", button: 2, then: `const p = document.getElementById("contentAreaContextMenu"); const r = { state: p?.state, items: [...(p?.children ?? [])].map(i => i.getAttribute("label")) }; p?.hidePopup(); return r;` }),
  feature("context menu on a link", { click: "#blank", button: 2, then: `const p = document.getElementById("contentAreaContextMenu"); const r = { state: p?.state, items: [...(p?.children ?? [])].map(i => i.getAttribute("label")) }; p?.hidePopup(); return r;` }),
  feature("fullscreen", { click: "#fullscreen", settle: 1500, then: `const r = { windowFullScreen: window.fullScreen, inDOMFullscreen: document.documentElement.hasAttribute("inDOMFullscreen"), chromeFullscreenElement: document.fullscreenElement?.localName, warning: document.getElementById("fullscreen-warning")?.hasAttribute("onscreen"), warningSite: document.querySelector("#fullscreen-warning .pointerlockfswarning-domain-text")?.textContent };
    document.exitFullscreen?.(); await new Promise(r => setTimeout(r, 1000)); r.afterExit = window.fullScreen; r.attrAfterExit = document.documentElement.hasAttribute("inDOMFullscreen"); window.fullScreen = false; return r;` }),
  feature("print", { click: "#print", settle: 4000, then: `const f = Services.prefs.getStringPref("print.printer_Mozilla_Save_to_PDF.print_to_filename"); return { printedPdf: await IOUtils.exists(f), bytes: (await IOUtils.exists(f)) ? (await IOUtils.stat(f)).size : 0 };` }),
  feature("download", { click: "#download", settle: 2500 }),
  feature("downloads folder", { code: `const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs"); const l = await Downloads.getList(Downloads.ALL); return (await l.getAll()).map(d => ({ url: d.source.url, target: d.target.path, done: d.succeeded }));` }),
  feature("pane state", { code: `return { active: browser.docShellIsActive, bcActive: browser.browsingContext.isActive, windowFocused: Services.focus.activeWindow === window, group: browser.getAttribute("messagemanagergroup") };` }),
  feature("find in page", { code: `const fb = await gBrowser.getFindBar(); if (!fb) return { findBar: false };
    fb.onFindCommand(); await new Promise(r => setTimeout(r, 300));
    const result = await new Promise(resolve => { const l = { onFindResult(d) { browser.finder.removeResultListener(l); resolve(d); }, onMatchesCountResult() {}, onHighlightFinished() {}, onCurrentSelection() {} }; browser.finder.addResultListener(l); browser.finder.fastFind("Right-click", false, false); setTimeout(() => resolve({ timeout: true }), 3000); });
    const count = await new Promise(resolve => { const l = { onMatchesCountResult(d) { browser.finder.removeResultListener(l); resolve(d); }, onFindResult() {}, onHighlightFinished() {}, onCurrentSelection() {} }; browser.finder.addResultListener(l); browser.finder.requestMatchesCount("Right-click", false); setTimeout(() => resolve({ timeout: true }), 3000); });
    return { findBar: true, barShown: !fb.hidden, barOnThisPane: fb.browser === browser, found: result.result === Ci.nsITypeAheadFind.FIND_FOUND, matches: count.total };` }),
  feature("tooltip", { click: "#tooltip", move: true, settle: 2000, then: `const t = document.getElementById("aHTMLTooltip"); const s = t?.state; t?.hidePopup?.(); return { tooltip: Boolean(t), state: s, label: t?.label };` }),
  feature("PDF", { click: "#pdf", settle: 2500 }),
  feature("back to features 2", { code: go("/features") }),
  feature("HTTP auth", { click: "#auth", settle: 2000 }),
  feature("back to features 3", { code: go("/features") }),
  feature("network error page", { click: "#neterror", settle: 2000 }),
  feature("back to features 4", { code: go("/features") }),
  feature("unknown scheme link", { click: "#external", settle: 2000 }),
  feature("login page", { code: go("/login") }),
  feature("save password prompt", { click: "#submit", settle: 2000, then: ANSWER(true) }),
  feature("beforeunload page", { code: go("/leave") }),
  feature("type in page (sticky activation)", { click: "#t" }),
  feature("leave with unsaved work", { click: "#away", settle: 2000 }),
  feature("crash a page", { code: `const b = await agent.host.open("http://127.0.0.1:8792/target", { window: true }); await new Promise(r => setTimeout(r, 1200));
    const pid = b.browsingContext.currentWindowGlobal.osPid; Cc["@mozilla.org/processtools-service;1"].getService(Ci.nsIProcessToolsService).kill(pid); await new Promise(r => setTimeout(r, 2000));
    return { killedPid: pid, url: b.currentURI?.spec, remote: b.isRemoteBrowser, crashedAttr: b.getAttribute("crashed"), hasPage: Boolean(b.browsingContext?.currentWindowGlobal) };`, settle: 500,
    then: `await new Promise(r => setTimeout(r, 2500)); return { panes: agent.host.list().map(p => p.url), current: agent.current?.currentURI.spec, hasPage: Boolean(agent.current?.browsingContext?.currentWindowGlobal), chat: [...(document.querySelector("#chat")?.querySelectorAll("p") ?? [])].slice(-2).map(p => p.textContent) };` }),
  { check: "screenshot after crash", tool: "spike_screenshot", args: {} },
];
