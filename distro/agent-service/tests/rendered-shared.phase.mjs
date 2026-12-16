// Rendered-check phase (distro/rendered-check/run.mjs): the app, started with
// SKINK_USE_SHARED_AGENT_SERVICE, chats through the shared agent service.
// Needs SEED_CONFIG with a provider sign-in. Writes the service's pids to
// $SKINK_AGENT_SERVICE_DIR/phase-<n>.json so runs can be compared.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export async function run({ win, startedAt, log }) {
  const dir = process.env.SKINK_AGENT_SERVICE_DIR;
  const discovery = JSON.parse(readFileSync(join(dir, "agent-service.json"), "utf8"));
  log("shared service", { pid: discovery.pid, goosePid: discovery.goosePid });

  const cdp = await win.context().newCDPSession(win);
  const errors = [];
  cdp.on("Runtime.consoleAPICalled", (e) => {
    if (e.type === "error" && e.timestamp >= startedAt)
      errors.push(e.args.map((a) => a.value ?? a.description).join(" "));
  });
  await cdp.send("Runtime.enable");

  const word = `shared-ok-${readdirSync(dir).filter((f) => f.startsWith("phase-")).length + 1}`;
  const input = win.locator('[data-testid="chat-input"]');
  await input.waitFor({ timeout: 60000 });
  await input.click();
  await win.keyboard.type(`Reply with exactly this word and nothing else: ${word}`);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter" });
  const t0 = Date.now();
  await win.waitForTimeout(1500);
  await win.screenshot({ path: join(dir, `${word}-sent.png`) });
  // The agent's own bubble: the word also shows in the user's message and
  // the chat's generated title.
  await win.waitForFunction(
    (w) =>
      [...document.querySelectorAll(".goose-message")].some((el) =>
        el.innerText.includes(w),
      ),
    word,
    { timeout: 120000 },
  ).catch(async (error) => {
    await win.screenshot({ path: join(dir, `${word}-timeout.png`) });
    throw error;
  });
  log("reply seen in", Date.now() - t0, "ms");
  await win.screenshot({ path: join(dir, `${word}.png`) });
  log("console errors since start", errors.length, errors.slice(0, 5));

  const out = join(dir, `phase-${word}.json`);
  if (!existsSync(out))
    writeFileSync(out, JSON.stringify({ word, pid: discovery.pid, goosePid: discovery.goosePid, errors }));
}
