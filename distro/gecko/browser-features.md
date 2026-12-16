# Browser features in Skink's own window

**Question.** Path 1 puts the chat and the pages in one Skink window built on Gecko. A browser does much more than draw pages, and most of that lives in Firefox's own window, not in Gecko: permission prompts, dialogs, popups, menus, downloads and more. What does each feature cost when the window is Skink's?

**Answer.** About 320 lines in Skink's window, mostly reusing Firefox's own code, made every feature tested here work except four the test couldn't check. Those four gave the same non-result in Firefox's own window, on a locked and on an unlocked screen. Firefox's own window restyled as Skink (approach B) gets the same features for one CSS rule, but uses about 2.5 times the memory and runs all of Firefox's window code underneath.

**Recommendation.** Keep Skink's own window (approach A) and reuse Firefox's modules. Three pieces of Firefox would make this cheaper and less fragile if Firefox shared them (see [Asks for Firefox](#asks-for-firefox)).

## How it was tested

A test page (`fixtures/features.mjs`) has a button or link for each feature. For every feature, the test:

1. clicks it as a person would, with a trusted click from inside the page's process;
2. records which windows, popups and prompts appeared and what the page logged;
3. answers or closes what appeared.

The same suite ran in three windows, all from the same Gecko build:

- **Skink's window (A):** `skink.xhtml` with the features below added.
- **Firefox's window:** Firefox's normal window with the Skink panel (Path 3b), as the reference.
- **B, restyled:** Firefox's window with its tab strip and toolbars hidden by one CSS rule.

The suite ran first on a locked screen, then again on an unlocked one. Some settings stand in for a person at the screen. All of them are test-only and set in the test profile:

- **Window state.** macOS reports the window as hidden, so the test turns on Gecko's focus test mode and marks the page active before each feature.
- **Media.** Camera and microphone are Gecko's fake devices.
- **Location.** Comes from the test server.
- **Passwords.** The login form is filled in advance, so the test turns off Firefox's check that a person typed the password.
- **Printing and downloads.** Go silently to the run's own folder.
- **Crash reports.** Firefox's checks for unsent crash reports are off (see [Found while testing](#found-while-testing)).
- **Prompts.** Firefox's half-second delay before a prompt accepts clicks is off.

## Results

"Free" means the feature worked once the pane carried the attributes Firefox's tabs carry, with no code of its own.

| Feature | Skink's window (A) | How, and lines added | Firefox's window and B |
| --- | --- | --- | --- |
| `alert`, `confirm`, `prompt` | Works, as a separate small window | Free | Works, inside the tab |
| HTTP sign-in, "Leave this page?" | Works, as a separate small window | Free | Works, inside the tab |
| `<select>` dropdown | Works | Free | Works |
| Location, notification and camera prompts | Work: the page got a position, a "denied" and a camera stream | Firefox's prompt system and markup, reused; about 45 lines, shared with the next three rows | Work |
| Save password prompt | Works: "Save password for …?" | Same prompt system; no extra lines | Works |
| `window.open`, `target=_blank` | Open a Skink pane | `nsIBrowserDOMWindow`, rebuilt; about 60 lines | A popup with window features opens a new Firefox window |
| Sign-in popup (`window.opener`, `postMessage`, `window.close`) | Works: the opener got the token and the popup's pane closed | Same 60 lines | Works |
| Right-click menu | Works: Skink's own short menu. On a link: open in a new pane, copy link. On selected text: copy, ask Skink. Always: back, reload | Rebuilt; about 70 lines | Firefox's full menu |
| Find in page (Cmd+F) | Works: find bar shows and finds the text | Firefox's find bar, reused; part of 22 lines | Works |
| PDF viewer | Works, including search inside the PDF | Free, plus 1 line for search | Works |
| Print (`window.print()`) | Works: the system print dialog (a PDF in the test) | Firefox's print code, reused; about 10 lines | Works, with Firefox's print preview |
| Downloads | Work: the file saves and the chat says "Downloaded … to …" | Saving is free; the chat line is about 20 lines | Firefox's downloads panel |
| Network error page | Works | Free | Works |
| Page crash | Works: Skink puts a fresh pane in place, reloads the page once and says so in the chat | Rebuilt; about 22 lines | Firefox's crashed-tab page |
| Pages stay live when macOS reports the window hidden | Works | 1 attribute (`manualactiveness`), part of the 22 lines | Works |
| Full screen | Works: the page enters and leaves full screen and gets its events, and Firefox's warning names the site ("127.0.0.1:8792 is now full screen") | Firefox's full-screen code, reused; about 40 lines | Works |
| Date picker | **Unverified.** The test's click didn't open it, on either screen | Nothing added | Same result |
| Tooltips (`title`) | **Unverified.** A test pointer move doesn't show them, on either screen | 1 element | Same result |
| Camera-in-use mark on the pane | **Unverified.** Wired to Firefox's sharing state, but Gecko's fake camera doesn't report as in use | About 8 lines | Same result: no mark on Firefox's tab |
| Link to an app (`skinktest://`, no app installed) | Nothing happens | Nothing added | Same result |

Every count includes comments and blank lines. The total is about 320 lines: 198 in `app.mjs`, 21 in `skink.xhtml`, 57 in `contextmenu.mjs`, 35 in `fullscreen.mjs`, 3 in `chat.mjs` and 3 in `jar.mn`. After these changes, Skink's window logs no errors in the final run. Before them, Firefox's page code logged errors from missing parts of Firefox's window on almost every page load.

### What "reused" took

Firefox's page features call into its window through a few names: `gBrowser` (the tab browser), `PopupNotifications`, `FullScreen` and `nsContextMenu`. Skink's window provides small stand-ins:

- **A tab browser stand-in** (about 45 lines). Panes act as tabs:
  - It has a selected pane and fires `TabSelect` when the pane changes.
  - It keeps a hidden tab element per pane, where Firefox's favicon and busy-state code writes.
  - It records camera sharing and hands the find bar to the PDF viewer.

  Firefox's prompts, camera code, PDF viewer and link handler all accept it.
- **Firefox's prompt markup** comes in through `#include popup-notifications.inc.xhtml`. That makes `skink.xhtml` a preprocessed file, so it needs the `xul:` namespace declared and six Fluent files linked.
- **Full screen** loads Firefox's `browser-fullScreenAndPointerLock.js` unchanged. It needs stand-ins for fifteen names from Firefox's window (toolbars, address bar, kiosk mode, the mouse tracker that reveals toolbars), four hidden placeholder elements, and the pane stack as the tab browser's `tabpanels`. Only the unlocked screen showed the last six of these: on a locked screen the window never finished entering full screen, so that code never ran. Missing pieces of this kind show up one at a time, which is why it's on the [asks](#asks-for-firefox).

### Not done, and what it would take

- **Dialogs inside the pane.** Firefox's in-tab dialog box (`TabDialogBox`) is about 270 lines inside `browser.js`, a script Skink's window can't load. Skink would copy it, or Firefox would move it into a module. The cost is mainly polish: separate dialog windows work and name the page that opened them.
- **Firefox's print preview** uses the same in-tab dialog box. Skink uses the system dialog meanwhile.
- **Not tested:**
  - file pickers (`<input type=file>`), drag and drop;
  - form and address autofill;
  - pointer lock, passkeys (WebAuthn), DRM video;
  - screen sharing, translations, reader view;
  - zoom, the back and forward history menu;
  - extensions.

The four unverified rows are limits of the test, not of Skink's window: the test's synthetic clicks and pointer moves don't open the date picker or show tooltips, Gecko's fake camera never reports as in use, and nothing is registered for `skinktest://`. They need a person at the screen, or a real camera and app.

## Found while testing

Two problems in the test harness, both fixed:

- **Downloads went to `~/Downloads`.** Given a relative run folder, Firefox ignored the relative download folder and saved the test download to the user's Downloads folder, and printing failed. Twelve copies of the 19-byte synthetic test file landed there before the comparison showed it. They were deleted, and the harness now makes the run folder absolute.
- **Firefox's crash checks reached the installed Firefox's folder.** On macOS the fork shares the installed Firefox's app data folder (`~/Library/Application Support/Firefox`). In every run of Firefox's window, and in one early run of Skink's, Firefox's check for unsent crash reports tried to list its `Crash Reports/pending` folder. The sandbox refused each listing, so nothing was read. Firefox's crash-file cleaner, which deletes old crash reports there, starts five minutes after launch, but it lists the folder before deleting anything, and those listings were refused. The harness now turns off all three crash checks. A shipping Skink needs its own app name, so that it gets its own folder.

## Which site is this?

Firefox's window shows the site's address and a lock in the address bar. Skink's window shows neither: its pane strip shows page titles. Firefox's prompts name the site ("Save password for http://127.0.0.1:8792?"), but the user also needs to know which site they are on before typing a password into it. Skink's window needs its own site display. That's a design task, not a code-size problem, and this spike didn't build it.

## Prompts stay the user's

Permission prompts, dialogs and the right-click menu are part of Skink's window, outside the page. The agent's page tools act only inside pages, so the agent can't answer a prompt or grant a permission. The test's own chrome hooks (`spike_chrome`, `spike_click`) are behind the test-only pref `skink.spike.testHooks`, which is off by default.

## Approach B: Firefox's window, restyled

Hiding Firefox's tab strip and toolbars takes one CSS rule:

```css
#navigator-toolbox { visibility: collapse !important; }
```

With them hidden, every feature still worked as in Firefox, including the permission prompts that normally hang from the address bar.

| Memory, fork processes only | Idle | With one Tale page | Processes |
| --- | --- | --- | --- |
| Skink's window (A), with the features above | 464–533 MB | 751–798 MB | 4, then 6 |
| Firefox's window restyled (B) | 1228–1408 MB | 1421–1580 MB | 10, then 12 |

Two runs each, on the same build, with the stub agent in place of goose. The page's processes don't account for the gap. B starts Firefox's whole window: its new-tab page, its toolbar and menu code, and the services they start. Each of those would need hiding, turning off or taking over, and Firefox's keyboard shortcuts (new tab, address bar) still act on the hidden UI. Every Firefox release can change any of it.

B is the cheaper way to get every Firefox feature at once, and a reasonable fallback if A's list grows faster than expected. A costs less memory, and Skink's window holds only what Skink means it to.

## Asks for Firefox

Each of these would shrink Skink's window and stop it from depending on Firefox internals:

1. **Move `TabDialogBox` into a module.** Any window that hosts `<browser>` elements could then show dialogs and print preview inside the page.
2. **Name the tab-browser interface that page features use.** Firefox's prompts, camera code, PDF viewer and link handler each reach into `gBrowser` for a few methods. A named interface, or a check that tolerates a window without one, would replace Skink's stand-in.
3. **Let full screen run without Firefox's toolbars.** `FullScreen` assumes the address bar, toolbox, View menu, toolbar toggler and kiosk mode exist.

## Evidence and reruns

- Run logs: `evidence/features/`.
  - Unlocked screen, final: `features-unlocked-final-app`, `-panel` and `-b`.
  - Locked screen: `features-r9` (Skink's window), `features-panel-r4` (Firefox's window), `features-b-r3` (restyled).
  - Memory: `mem-app-1`, `mem-app-2`, `mem-b-1`, `mem-b-2`.
  - `compare.txt` sets the three windows side by side (unlocked runs); `compare-locked.txt` is the locked-screen table.
- Code: the fork patch is `evidence/fork/skink-gecko-fork.patch`. The window's files are `browser/base/content/skink/{app,contextmenu,fullscreen,chat}.mjs` and `skink.xhtml`.
- The suites are copied under `code/fork/` as `steps-features*.mjs`. Their runner is `agentd.mjs`, and `compare-features.cjs` prints the comparison.
- Rerun, after `node fixtures/features.mjs 8792`:

  ```sh
  node agentd.mjs <run dir> --mode app   --no-goose --script ./steps-features.mjs
  node agentd.mjs <run dir> --mode panel --no-goose --script ./steps-features-panel.mjs
  node agentd.mjs <run dir> --mode panel --no-goose --script ./steps-features-b.mjs
  node compare-features.cjs <app run> <panel run> <B run>
  ```
