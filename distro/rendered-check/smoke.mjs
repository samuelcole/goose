// Example phase: reports the app's title and the console errors logged since
// the run started. `Runtime.enable` replays every message the page logged
// before you attached, so messages are filtered by their timestamp.
export async function run({ win, startedAt, log }) {
  const cdp = await win.context().newCDPSession(win);
  const errors = [];
  cdp.on("Runtime.consoleAPICalled", (e) => {
    if (e.type === "error" && e.timestamp >= startedAt)
      errors.push(e.args.map((a) => a.value ?? a.description).join(" "));
  });
  await cdp.send("Runtime.enable");
  await win.waitForTimeout(3000);
  log("title", await win.title());
  log("console errors since start", errors.length, errors.slice(0, 5));
}
