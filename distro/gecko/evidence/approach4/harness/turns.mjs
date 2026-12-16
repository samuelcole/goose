// Drives Smart Window turns from chrome scope and reads its own conversation.
import { chrome, PRELUDE } from "./sw.mjs";

export async function openSmartWindow(bidi) {
  return chrome(bidi, `${PRELUDE}
    if (!AIWindow.isAIWindowActive(win)) AIWindow.toggleAIWindow(win, true, "other");
    win.gBrowser.selectedTab = win.gBrowser.addTab(win.BROWSER_NEW_TAB_URL, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    for (let i = 0; i < 200; i++) {
      const el = AIWindowUI.findAiWindow(win.gBrowser.selectedBrowser);
      if (el?.smartbar) return { url: win.gBrowser.selectedBrowser.currentURI.spec, mode: el.mode };
      await sleep(100);
    }
    return { error: "no ai-window", url: win.gBrowser.selectedBrowser.currentURI.spec };`);
}

// Submits as a typed message (submitType "typed"), the same path the Smartbar's
// Enter takes after it reads the editor.
export async function ask(bidi, text) {
  return chrome(bidi, `${PRELUDE}
    const el = chatWindow();
    window.__swt0 = Date.now();
    // As the Smartbar's commit does: the current tab rides along as context.
    const { pageUrl: contextPageUrl, contextWebsites } = el.smartbar?.getCurrentContextData?.() ?? {};
    el.submitChatMessage({ text: args.text, submitType: "enter", contextMentions: contextWebsites ?? [], contextPageUrl });
    return { mode: el.mode };`, { text });
}

export async function waitTurn(bidi, { timeoutMs = 180000, quietMs = 2500 } = {}) {
  const t0 = Date.now();
  let lastSig = "";
  let since = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const snap = await transcript(bidi);
    const last = snap.messages.at(-1);
    const sig = JSON.stringify(snap.messages);
    if (sig !== lastSig) { lastSig = sig; since = Date.now(); }
    const done = last && last.role === "assistant" && last.text && !last.toolCalls && Date.now() - since > quietMs;
    if (done) return { ...snap, wallMs: snap.sinceSubmitMs };
    await new Promise((r) => setTimeout(r, 300));
  }
  const snap = await transcript(bidi);
  return { ...snap, timedOut: true };
}

export async function transcript(bidi) {
  return chrome(bidi, `${PRELUDE}
    const el = chatWindow();
    const roles = ["user", "assistant", "system", "tool"];
    const msgs = (el?.conversation?.messages ?? []).filter(m => m.role !== 2).map(m => {
      const c = m.content ?? {};
      const out = { role: roles[m.role] };
      const calls = c.tool_calls ?? c.body?.tool_calls;
      if (calls) out.toolCalls = calls.map(t => ({ name: t.function?.name, args: t.function?.arguments }));
      else if (m.role === 3) { out.tool = c.name; out.body = typeof c.body === "string" ? c.body.slice(0, 600) : JSON.stringify(c.body).slice(0, 600); }
      else out.text = typeof c.body === "string" ? c.body : JSON.stringify(c.body ?? "");
      return out;
    });
    return { mode: el?.mode, sinceSubmitMs: Date.now() - (window.__swt0 ?? Date.now()), messages: msgs,
      tabs: win.gBrowser.tabs.map(t => t.linkedBrowser.currentURI.spec), selected: win.gBrowser.selectedBrowser.currentURI.spec,
      sidebarOpen: !!win.document.getElementById(AIWindowUI.BROWSER_ID)?.checkVisibility?.() };`);
}

// Answers the tab-modal confirm PageActions shows, if one is open.
export async function answerConfirm(bidi, accept) {
  return chrome(bidi, `${PRELUDE}
    for (let i = 0; i < 100; i++) {
      for (const tab of win.gBrowser.tabs) {
        const mgr = win.gBrowser.getTabDialogBox(tab.linkedBrowser).getTabDialogManager();
        const d = mgr._dialogs?.[0];
        const doc = d?._frame?.contentDocument;
        const dialog = doc?.querySelector("dialog");
        let ready = false;
        try { ready = !!dialog?.getButton?.("accept"); } catch {}
        if (ready) {
          const text = doc.getElementById("infoBody")?.textContent ?? doc.body?.textContent;
          const title = doc.getElementById("infoTitle")?.textContent;
          dialog.getButton(args.accept ? "accept" : "cancel").click();
          return { answered: args.accept ? "accept" : "cancel", title, text: (text ?? "").slice(0, 400) };
        }
      }
      await sleep(100);
    }
    return { answered: null };`, { accept });
}
