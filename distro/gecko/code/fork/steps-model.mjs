// The agent is always on: timers start turns, the browser is quit between them.
const A = "http://127.0.0.1:8791";
export default [
  { timer: `Open ${A}/news in a new window, and ${A}/shop in a new tab, then focus the news tab.` },
  { check: "after timer: tabs", tool: "browser_tabs", args: { action: "list" } },
  { check: "after-timer", tool: "spike_screenshot", args: {} },
  { quit: true },
  { timer: `Open ${A}/tools in a new tab and tell me which tools that page offers.` },
  { check: "after relaunch: tabs", tool: "browser_tabs", args: { action: "list" } },
  { check: "user's shop tab", tool: "browser_tabs", args: { action: "open", url: `${A}/shop` } },
  { focusLast: true },
  { user: "Open the dark navy Cruiser." },
  { check: "shop page after direct command", tool: "browser_read", args: {} },
  { user: "Open the navy one." },
  { user: "On tale.fyi, find the passage in Walden where Thoreau says why he went to the woods, and show it to me in the browser. Use the page's own tools when it offers them." },
  { wait: 800 },
  { check: "walden-by-model", tool: "spike_screenshot", args: {} },
  { timer: "Close any tab showing the shop page." },
  { check: "end: tabs", tool: "browser_tabs", args: { action: "list" } },
];
