export default [
  { check: "hide Firefox's toolbars", tool: "spike_chrome", args: { code: `window.windowUtils.loadSheetUsingURIString("data:text/css," + encodeURIComponent("#navigator-toolbox { visibility: collapse !important; }"), window.windowUtils.AUTHOR_SHEET); return true;` } },
  { check: "list", tool: "browser_tabs", args: { action: "list" } },
  { wait: 3000 },
  { mem: "idle" },
  { check: "open Tale (to reader tools)", tool: "browser_tabs", args: { action: "open", url: "https://tale.fyi/walden" } },
  { focusLast: true },
  { wait: 1500 },
  { check: "find", tool: "browser_call_page_tool", args: { name: "find", input: { query: "I went to the woods because I wished to live deliberately" } } },
  { check: "point_at", tool: "browser_call_page_tool", args: { name: "point_at", input: { anchor: "where-i-lived-and-what-i-lived-for-p19" } } },
  { check: "read", tool: "browser_read", args: {} },
  { wait: 3000 },
  { mem: "withTale" },
];
