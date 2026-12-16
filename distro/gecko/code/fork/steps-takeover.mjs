const A = "http://127.0.0.1:8791";
export default [
  { check: "open shop", tool: "browser_tabs", args: { action: "open", url: `${A}/shop` } },
  { focusLast: true },
  { wait: 800 },
  { check: "user clicks the page", tool: "spike_user_input", args: {} },
  { check: "agent's click refused while user acts", tool: "browser_choose", args: { target: "dark navy Cruiser" } },
  { check: "agent may still read", tool: "browser_read", args: {} },
  { wait: 10500 },
  { check: "after hold lapses, agent acts", tool: "browser_choose", args: { target: "dark navy Cruiser" } },
];
