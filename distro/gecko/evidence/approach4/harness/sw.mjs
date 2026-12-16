// Approach 4 harness: launches the aiwindow build on a throwaway profile with
// Smart Window pointed at a local OpenAI-compatible endpoint (Ollama), and
// drives it over WebDriver BiDi in chrome scope. The remote agent is a test
// harness only; the product path doesn't need it.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Bidi, rssMB } from "./bidi.mjs";

export const FIREFOX =
  process.env.FIREFOX ??
  `${process.env.HOME}/Code/firefox-spike/obj-aiwindow/dist/Nightly.app/Contents/MacOS/firefox`;

export function prefs({ model, endpoint = "http://127.0.0.1:11434/v1", pageActions = true, extra = {} }) {
  return {
    "browser.shell.checkDefaultBrowser": false,
    "browser.startup.homepage_override.mstone": "ignore",
    "browser.aboutwelcome.enabled": false,
    "datareporting.policy.dataSubmissionEnabled": false,
    "datareporting.healthreport.uploadEnabled": false,
    "toolkit.telemetry.reportingpolicy.firstRun": false,
    "app.update.disabledForTesting": true,
    "browser.startup.page": 0,
    "browser.tabs.warnOnClose": false,
    "browser.sessionstore.resume_from_crash": false,
    // Smart Window, local only: guest auth with a placeholder token (the
    // custom endpoint ignores it), the custom model choice, Ollama.
    "browser.smartwindow.enabled": true,
    "browser.smartwindow.firstrun.hasCompleted": true,
    "browser.smartwindow.tos.consentTime": Math.floor(Date.now() / 1000),
    "browser.smartwindow.auth.impl": "guest",
    "browser.smartwindow.auth.guest.token": "local-only",
    "browser.smartwindow.firstrun.modelChoice": "0",
    "browser.smartwindow.customEndpoint": endpoint,
    "browser.smartwindow.model": model,
    "browser.smartwindow.memories.generateFromHistory": false,
    "browser.smartwindow.memories.generateFromConversation": false,
    "browser.smartwindow.actionsToolbar.enabled": false,
    "browser.smartwindow.smartformfill.enabled": false,
    "browser.smartwindow.autoTabGrouping.enabled": false,
    "browser.smartwindow.resumeActivity.enabled": false,
    "browser.smartwindow.agent.suggestions.enabled": false,
    "browser.smartwindow.location.enabled": false,
    "browser.smartwindow.pageActions.enabled": pageActions,
    "browser.smartwindow.pageActions.logLevel": "All",
    "browser.smartwindow.chatConversation.logLevel": "All",
    "browser.ml.logLevel": "Error",
    // The remote agent (test harness only) turns ML off among its recommended prefs.
    "remote.prefs.recommended": false,
    "browser.ml.enable": true,
    "devtools.console.stdout.chrome": true,
    ...extra,
  };
}

export function makeProfile(dir, p) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "user.js"),
    Object.entries(p).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join("\n") + "\n"
  );
  return dir;
}

export async function launch(profile, logFile) {
  const child = spawn(FIREFOX, ["--profile", profile, "--no-remote", "--new-instance", "--remote-debugging-port=0"], {
    env: { ...process.env, MOZ_CRASHREPORTER_DISABLE: "1", MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const { createWriteStream } = await import("node:fs");
  const log = logFile ? createWriteStream(logFile) : null;
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = "";
    const onData = (d) => {
      log?.write(d);
      buf += d;
      const m = buf.match(/WebDriver BiDi listening on (ws:\/\/[^\s]+)/);
      if (m) resolve(m[1]);
    };
    child.stderr.on("data", onData);
    child.stdout.on("data", onData);
    child.on("exit", (c) => reject(new Error(`firefox exited ${c}: ${buf.slice(-2000)}`)));
    setTimeout(() => reject(new Error("no BiDi url: " + buf.slice(-2000))), 60000);
  });
  const bidi = await Bidi.connect(wsUrl);
  return { child, bidi, log };
}

// Evaluates an async function body in the top browser window's chrome scope.
export async function chrome(bidi, body, args = {}) {
  const tree = await bidi.send("browsingContext.getTree", { "moz:scope": "chrome" });
  const ctx = tree.contexts.find((c) => c.url === "chrome://browser/content/browser.xhtml") ?? tree.contexts[0];
  const res = await bidi.send("script.evaluate", {
    expression: `(async () => { const args = ${JSON.stringify(args)}; ${body} })().then(v => JSON.stringify(v ?? null))`,
    target: { context: ctx.context },
    awaitPromise: true,
  });
  if (res.type === "exception") throw new Error(res.exceptionDetails.text + " " + JSON.stringify(res.exceptionDetails.stackTrace ?? "").slice(0, 600));
  return JSON.parse(res.result.value);
}

export const PRELUDE = `
  const { AIWindow } = ChromeUtils.importESModule("moz-src:///browser/components/aiwindow/ui/modules/AIWindow.sys.mjs");
  const { AIWindowUI } = ChromeUtils.importESModule("moz-src:///browser/components/aiwindow/ui/modules/AIWindowUI.sys.mjs");
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const chatWindow = () => {
    const side = win.document.getElementById(AIWindowUI.BROWSER_ID);
    const sideEl = side && AIWindowUI.findAiWindow(side);
    if (sideEl && sideEl.conversation?.messages?.length) return sideEl;
    for (const tab of win.gBrowser.tabs) {
      const el = AIWindowUI.findAiWindow(tab.linkedBrowser);
      if (el) return el;
    }
    return sideEl;
  };
`;

export { rssMB };
