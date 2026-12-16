// Minimal WebDriver BiDi client for Firefox (no deps; Node >= 22 global WebSocket).
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const FIREFOX = process.env.FIREFOX ?? fileURLToPath(new URL("../../../../.spike/nightly/Firefox Nightly.app/Contents/MacOS/firefox", import.meta.url));

const PREFS = {
  "browser.shell.checkDefaultBrowser": false,
  "browser.startup.homepage_override.mstone": "ignore",
  "browser.aboutwelcome.enabled": false,
  "datareporting.policy.dataSubmissionEnabled": false,
  "toolkit.telemetry.reportingpolicy.firstRun": false,
  "app.update.disabledForTesting": true,
  "browser.startup.page": 0,
  "startup.homepage_welcome_url": "about:blank",
  "browser.tabs.warnOnClose": false,
  "xpinstall.signatures.required": false,
  "extensions.autoDisableScopes": 0,
  "sidebar.revamp": true,
  "sidebar.verticalTabs": false,
};

export function makeProfile(dir, extra = {}) {
  mkdirSync(dir, { recursive: true });
  const prefs = { ...PREFS, ...extra };
  writeFileSync(join(dir, "user.js"), Object.entries(prefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join("\n") + "\n");
  return dir;
}

export async function launch({ profile, port = 0, args = [], env = {} }) {
  const child = spawn(FIREFOX, ["--profile", profile, "--no-remote", "--new-instance", `--remote-debugging-port=${port}`, ...args], {
    env: { ...process.env, MOZ_CRASHREPORTER_DISABLE: "1", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = "";
    const onData = (d) => {
      buf += d;
      const m = buf.match(/WebDriver BiDi listening on (ws:\/\/[^\s]+)/);
      if (m) resolve(m[1]);
    };
    child.stderr.on("data", onData);
    child.stdout.on("data", onData);
    child.on("exit", (c) => reject(new Error(`firefox exited ${c}: ${buf.slice(-2000)}`)));
    setTimeout(() => reject(new Error("no BiDi url: " + buf.slice(-2000))), 30000);
  });
  return { child, wsUrl };
}

export class Bidi {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = new Set();
    ws.addEventListener("message", (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id != null && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id); this.pending.delete(msg.id);
        msg.type === "error" ? reject(new Error(`${msg.error}: ${msg.message}`)) : resolve(msg.result);
      } else if (msg.type === "event") for (const l of this.listeners) l(msg);
    });
    ws.addEventListener("close", () => {
      for (const { reject } of this.pending.values()) reject(new Error("Firefox closed"));
      this.pending.clear(); this.closed = true; this.onclose?.();
    });
  }
  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl.endsWith("/session") ? wsUrl : wsUrl.replace(/\/?$/, "/session"));
    await new Promise((r, j) => { ws.addEventListener("open", r, { once: true }); ws.addEventListener("error", j, { once: true }); });
    const b = new Bidi(ws);
    await b.send("session.new", { capabilities: { alwaysMatch: { webSocketUrl: true, unhandledPromptBehavior: { default: "ignore" } } } });
    return b;
  }
  send(method, params = {}) {
    if (this.closed) return Promise.reject(new Error("Firefox closed"));
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  close() { this.ws.close(); }
}

// Sum RSS (MB) of every process whose command line names the profile dir.
import { execSync } from "node:child_process";
export function rssMB(match) {
  const out = execSync(`ps -axo rss=,command=`).toString();
  return Math.round(out.split("\n").filter((l) => l.includes(match)).reduce((s, l) => s + parseInt(l.trim(), 10) || s, 0) / 1024);
}
