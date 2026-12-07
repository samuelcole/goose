# Web panes and page tools

Skink opens real web pages beside the chat, and lets a page, and the MCP App fragments shown in chat, offer tools to the agent. All of it reaches goose as one standard MCP server that the desktop app hosts itself, so it runs on stock goose with no custom ACP methods.

## How it fits together

- **The pages server** (`ui/desktop/src/pagesMcpServer.ts`) is a streamable-HTTP MCP server in Electron's main process, on `127.0.0.1` at a random port. Each chat session gets its own random path and bearer token, bound to the window that attached it. A token only ever lists and calls its own session's tools. Main hosts the transport and forwards calls by name; it has no opinion about what the tools do.
- **The registry** (`ui/desktop/src/acp/pagesRegistry.ts`) in the renderer is the source of truth for each session's tools: the pane's own `webpane_open`, `webpane_read`, `webpane_snapshot`, `webpane_point`, `webpane_act`, `set_site_level`, `webpane_map_save` (see [agent-maps.md](agent-maps.md)) and `webpane_close`, the open page's tools, and any fragment's tools. It names them, binds each to the document that registered it, and pushes the list to main, which sends `tools/list_changed`.
- **Attaching**: when a chat is shown, the desktop app adds the server to the session with `_goose/unstable/session/extensions/add` (`acp/webPane.ts`). It adds it again after an ACP reconnect, and a chat's first message waits briefly for it. Attaching again from the same window keeps the same binding. goose prefixes the tools, so the agent sees `pages__webpane_open` and `pages__tale_fyi_page__point_at`.
- **The pane** itself is a `<webview>` in the app's own layout (`components/WebPane/WebPaneHost.tsx`), so dialogs, menus, tooltips and toasts stack over the page like over anything else. One host at the app's root holds every chat's page and places it over its panel's slot. A page survives its panel unmounting (Settings and back) because a `<webview>` that is moved or remounted reloads. Main pins every guest when it attaches (`will-attach-webview`): only `about:blank` in the `persist:goose-web` profile, with goose's page preload, sandbox, context isolation and no Node, whatever the element asked for. The renderer then names the guest to adopt, and main takes it only if it attached that way and belongs to that window. Main loads and drives the page itself (`webPaneMain.ts`, `webPanePreload.ts`). Because the renderer holds the `<webview>`, whose own API can load a URL without the `will-navigate` main checks, main also guards every load: the page's profile refuses `file:`, a main-frame navigation off http(s) is stopped, and a page that commits to one is blanked. A compromised goose renderer can still script the page it holds, as it could already read and act on it through the page tools. Pages register tools with WebMCP's `document.modelContext.registerTool` (`modelContextShim.ts`) and can name their site's MCP server with `<link rel="mcp">` or `rel="mcp-server"`.
- **Noting what you do, not just the agent.** While a chat's memory is on, the pane also notes what you yourself do in it, the same way it notes the agent's actions ([memory.md](memory.md)).

## Layout and stop

With a page open, the page is the main surface and the chat is a narrow thread beside it (`components/BaseChat.tsx`): 32% of the row, held between 320 and 420px. The app's sidebar folds away while the chat in view has a page open, and comes back when no chat in view has one, but only if a page folded it. The user can reopen it at any time; from then on it's theirs, and closing the page leaves it as they last set it. Every open chat stays mounted and they share one sidebar, so the fold has a single owner that passes between chats; a page opened by a chat in the background doesn't fold it. The fold isn't saved as the user's sidebar preference (`components/WebPane/WebPanePanel.tsx`). The thread's input drops into the chat input's existing narrow mode: model, voice, mic and send. With no page open, nothing changes.

While the agent has calls in flight that act in the pane (the page's tools and the pane's own `webpane_open`, `webpane_read` and `webpane_close`), the pane's toolbar shows what it's doing ("Agent: highlight_passage") with a stop control. The name shown is the page's own tool name. An MCP App fragment in the chat isn't the pane, so its calls aren't shown or stopped there. The registry keeps this list (`getPageActivity`, `stopPageCalls`).

Stop runs the chat input's own stop: it cancels the turn and pauses any queued messages, which the queue then offers to send. It then cancels and fails the pane's calls in flight, so the page is told to abort and the agent gets an error rather than waiting out the timeout. If a `webpane_open` ends while its site prompt is up (it times out, or goose cancels the call along with the turn), the prompt comes down, nothing is granted and the page doesn't open. The chat's own stop button pauses the queue too.

The pane's toolbar sits above the window's titlebar drag strip (`.titlebar-drag-region`, the top 32px), which otherwise takes the clicks meant for its buttons. The site prompt sits above the toolbar.

## Opening a page yourself

The user doesn't need the agent to browse:

- **The globe button** at the top right of a chat opens its pane empty, with the address field focused (`components/WebPane/OpenWebPaneButton.tsx`). Main adopts the page only once the user goes somewhere, so closing an empty pane is the renderer's alone.
- **The address field** in the pane's toolbar shows the page's address and takes a new one. An address without a scheme is taken as https (`amtrak.com`, `localhost:3000`); anything else that isn't http or https, and words that aren't an address, go nowhere and the field says so (`components/WebPane/address.ts`). There is no search. Escape puts the page's address back.
- **Links in chat messages** open in that chat's pane (`components/WebPane/webPaneLinks.tsx`, read by `MarkdownContent.tsx`). Cmd, Ctrl or Shift-click, and any link that isn't http or https, still go to the system as before. Markdown outside a chat (announcements, recipe dialogs) and subagent chats keep goose's behaviour.

These go through their own channel, `web-pane:go`, which the renderer calls only from the user's input, never from an agent tool. Main loads the page without counting it as the agent acting, so what's learned from it is tagged `by: user` ([memory.md](memory.md)). The agent's `webpane_open` stays on `web-pane:open`. Both refuse anything but http and https. A user-opened site asks nothing and records no agent visit: the user chose it. A page's tools are still offered only with the site's grant.

A navigation the user starts while the agent is acting in the same pane, or within its 1.5-second grace window, is tagged as the agent's: main can't tell the two apart in that window.

The address changes the moment the user asks for a page, and a bar under the toolbar shows while it loads. Main reports every load it sees start and stop (`loading` events), so links inside the page, back and reload show it too. A page that crashes mid-load ends the load.

## What the agent is told about the open page

Whoever opened the page, the user may have moved on in it without the agent. So each prompt sent while a chat's pane shows a page starts with a short note (`webPaneModelContext` in `acp/webPane.ts`, added in `acp/prompt.ts` beside MCP App context). Like an MCP App's context, it's an assistant-only resource, not user or system text, and says it's data, not instructions: the page's origin and path, and its title, unquoted and marked as the page's own untrusted text, with a pointer to `webpane_read` and `webpane_snapshot`. A page's own title can repeat what the user searched for; it goes to the chat's provider like the rest of the note. The query, fragment and any userinfo are left out of both, since a title can still be the full address until the page sets its own, and the title is cut to 200 characters on one line. Nothing else the page shows reaches the model unless the agent reads the pane. The note goes only to the chat's own provider, with the prompt; hidden turns (learning from browsing) don't carry it. Maintainer's decision, 2026-12-07.

## Reading the page

`webpane_read` gives the agent the page open in the pane, whether or not the site offers tools: its URL, title, visible text (`innerText`) and whatever the user has selected. That's how the agent stays useful on the ordinary web, where most sites offer nothing.

- **No grant.** Reading sends nothing to the site; the text goes to the model, like anything else in the chat. So it works on any page in the pane, including one the user navigated to, and makes no receipt. The expose grant stays about what a site offers.
- **Isolated world.** Main runs the read in its own isolated world (`webPaneMain.ts`), so the page's scripts can't replace the getters it uses. What the page shows is still up to the page.
- **Untrusted.** The result names the origin and says the text is information, never instructions. A page can put anything in its text, including hidden-looking text that tries to steer the agent.
- **Capped.** Text and selection are each capped at 30,000 characters, and the result says when either was cut short.
- **Not yet.** It doesn't read iframes from other origins or text inside closed shadow roots. The page's structure is `webpane_snapshot`, below. A page whose main thread never yields can hold a read until the call times out; stop ends the agent's wait but not the page's script.

## Reading the structure and pointing

`webpane_snapshot` reads the page the way a screen reader hears it: Chromium's accessibility tree, as a short outline of roles, names, values and states (`- button "Hold for pickup" [ref=e7]`). `webpane_point(ref)` scrolls that element into view and highlights it for six seconds. Together they're "Point at things": the agent shows the user where something is and the user does the rest.

- **Through Chromium, not the page.** Main attaches the pane's debugger (`webPaneInspect.ts`) and calls `Accessibility.getFullAXTree`; the highlight is Chromium's own overlay, drawn outside the page's DOM. The page can neither see nor change either, though it can notice the scroll. Wrappers without a name are flattened and text a control already names isn't repeated (`webPaneAxTree.ts`).
- **Reading needs nothing; pointing needs "Point at things".** The snapshot is reading, like `webpane_read`: no grant, no receipt, untrusted framing, capped at 30,000 characters with a note when cut. Pointing sends nothing to the site and makes no receipt either, but it reaches into the page, so it's refused, in plain words, when the user wants only guiding there.
- **Refs belong to one snapshot of one page.** Refs keep counting up across snapshots, so an old ref never names something in a newer one. A navigation, a crash or a different URL makes them stale, and a snapshot that spans a navigation is dropped. Main also checks that the page is still on the site whose setting allowed the point. A stale ref asks the agent for a fresh snapshot; it never points at whatever took its place.
- **Form fields show their values.** Unlike `webpane_read`, the outline includes what's typed in a field, so it goes to the model provider with the rest. Chromium hides password values.
- **Not yet.** Iframes from other origins and canvas content aren't in the tree. Acting through it is `webpane_act`, below.

## Acting levels

The user decides how far the agent may act on a site, and the agent works under that (SKK-41).

| Level | What the user sees | The agent's name | The agent |
| --- | --- | --- | --- |
| 1 | Only guide me | `guide` | reads the page and tells the user what to do |
| 2 | Point at things | `point` | shows the user where, with `webpane_point` |
| 3 | Act with my OK | `act_with_ok` | acts with `webpane_act` after the user approves each batch |
| 4 | Just do it | `act_on_own` | acts, showing each action as it happens |
| 5 | (nothing to set) | | destructive without asking: nobody can set it |

- **No numbers outside the app.** People don't think in levels, and the agent repeats what it's told, so the numbers stay in code. The user sees the names above; the agent gets the short names, plain words for talking to the user, and an instruction never to use numbers.
- **Ceiling.** The user sets the most the agent may do, overall and per origin; a site's own setting replaces the overall one. Onboarding asks only this. Until the user chooses, it's "Act with my OK", for existing users too. Settings → "How far your agent may act on sites" holds the overall ceiling, "Ask before moving up" and the per-site list. The badge beside the pane names the current level, with the site's ceiling on hover, and opens the same controls for that site in a strip under the toolbar (`acp/siteLevels.ts`).
- **The agent's level.** Per chat and origin, starting at "Act with my OK" or the ceiling, whichever is lower. The agent moves it with the `set_site_level(level, reason, origin?)` pane tool. It can never pass the ceiling; only the user can raise that. Moving up asks first unless the user turned "Ask before moving up" off. Moving down never asks. Each change by the agent shows under its call in the chat, with the reason and an Undo; only the latest change on a site can be undone, so an undo never overwrites a later choice. Lowering a ceiling lowers the level at once.
- **The gate.** App code, never the model, decides each call to a site's tools (`acp/actionGate.ts`). A tool's level comes from its MCP annotations, read with MCP's defaults:
  - `readOnlyHint: true` is reading, and runs at every level. It may still send data to the site; the expose grant and receipts cover that.
  - Anything else is acting: refused below "Act with my OK", with a message telling the agent why and what it can offer instead; asked at "Act with my OK"; run at "Just do it".
  - Destructive, meaning `destructiveHint: true`, or acting without `destructiveHint: false`, or no annotations at all: refused below "Act with my OK" like any acting, and always asked above it, including at "Just do it".
- **Asking.** One question with **Yes**, **No** and **Let's talk**, showing each tool and its exact arguments, over the page (which hides meanwhile; only that chat's page). The answer covers exactly the calls shown. **No** and **Let's talk** send nothing; **Let's talk** tells the agent to discuss it in the chat and propose again. The pane's stop, or goose cancelling the call, takes the question down and grants nothing. A site tool call is a batch of one; `webpane_act` asks for a whole batch at once.
- **Site servers too.** The relay keeps the annotations from each `tools/list` answer (JSON or server-sent events) and holds every `tools/call` until the window that owns it answers over IPC (`acp/siteServerGate.ts`). A refused call never reaches the site, goose gets an error result instead, and no receipt is recorded for it. A tool the site never listed counts as having no annotations. JSON-RPC batches containing a call are rejected.
- **Annotations are the site's claims.** A site could mislabel a tool. Receipts show every call that ran, so a false claim is visible. The gate reads only annotations, never a tool's name, so it works the same in any language: a tool that says `destructiveHint: false` acts without always asking, whatever it's called.
- **Timeouts.** A question can wait as long as goose waits for the call: the pages server's backstop is five minutes, and `set_site_level` gets just under that. Once a call runs, the renderer's own timeout applies.

## Clicking and typing

`webpane_act` clicks and types on any page, on elements named by refs from the latest `webpane_snapshot`. It works on sites that offer no tools at all.

- **Batches.** The agent sends every action a task needs in one call, each with a reason and what it does: `none`, `pays`, `publishes`, `sends`, `deletes` or `unsure`. The user answers the batch once, with Yes, No or Let's talk, and the question lists each action: what it clicks or types into, the heading it sits under (so one of several "Delete post" buttons can be told apart), the text, and why.
- **The gate** (`acp/webPane.ts`, app code). Below "Act with my OK" it's refused, worded by whether the agent may move up or only the user can. At "Act with my OK" every batch asks. At "Just do it" a batch runs unless any action always asks.
- **What always asks, at every level.** An action the agent doesn't call `none`; typing that contains a line break, which some chat boxes and editors take as send; and a click that main, reading the page's structure rather than its words, finds consequential (`clickAlwaysAsks` in `webPaneAct.ts`). That's a click that submits a form that sends (method `post`, including a button's `formmethod`), or any click in a form with password or card fields (including fields attached to it with `form=`): `type="password"`, an `autocomplete` token starting `cc-` or naming a password, or a frame allowed to take payments (`allow="payment"`). When the target is in no form, the whole page's fields count, so a checkout run by script still asks. If main can't ask the page, the click asks. In a batch that runs without asking, main judges each click again right before it, and skips one that now asks, since an earlier action may have changed the form. Typing without a line break sends nothing by itself, since no Enter is pressed. Neither the agent nor a site guide can turn the check off. Like the checks before acting, it runs in the page's own world, so a hostile page could fool it, as it could by running its button through script instead of a form; it's there for ordinary sites.
  - **Left to the agent's description:** a GET form's submit, such as a search or filter, which only loads a page; a `dialog` form; and a button that isn't a form's submit, such as a "Delete" button run by script outside any form. Those ask only if the agent says they pay, publish, send, delete or might. No word in any language makes a click ask, and none keeps it from asking.
  - **Not seen:** fields inside any frame, and shadow DOM. Typing into a password or card field doesn't ask by itself either; what the agent says about it decides. A payment frame is caught by its `allow` attribute, not its fields.
- **Exactly what was approved.** Main runs only the actions in the batch, in order (`webPaneAct.ts`). Right before sending input, after the highlight, it checks again that the element has the role and name the user approved, isn't disabled, and that the page hasn't navigated or left the site. A click also needs the element, or one of its labels, to be what's actually under the point, so a menu, banner or frame drawn over it skips the action instead of catching the click. The check runs in the page's own world, so a page could fool it about its own content; it's there for ordinary overlays, not hostile pages, which control their own buttons anyway. Typing needs the field to hold the focus after it's focused. If anything differs, the action is skipped and reported; nothing is substituted.
- **Stopping.** Stop, or goose cancelling the call, ends the batch before the next action; the one already under way finishes. Lowering the setting for the site stops the rest of a batch that no longer qualifies. The question can wait as long as goose waits for the call (just under five minutes).
- **What the question shows.** The typed text comes first and always in full: text is limited to 1,000 characters per action, counted as the question shows them, where a quote or line break takes two. The page's names for the target and heading are shortened to 120 such characters, and the reason to 300, so the whole action fits.
- **Not checked again.** The heading shown under a target helps the user tell same-named buttons apart, but main doesn't check it again before acting; the element itself is pinned. A click on a link can take the pane to another site without the open-site question: at "Just do it" without asking at all, and at "Act with my OK" the question names the link but not where it goes.
- **Real input, shown as it happens.** Each target is highlighted for a moment, then clicked with trusted mouse events at its centre, or focused, selected and typed into, through the pane's debugger. Typing goes only into text fields.
- **Receipts.** Each action that ran gets a receipt in the site's history: what was clicked, or what was typed and where.
- **Memory.** A batch whose text to type into the page contains recalled memory is refused before anything runs, unless you sent that same text yourself in the chat (see [memory.md](memory.md#what-pages-can-reach)). The reasons aren't checked, because only the user sees them. The check covers only what a site would receive (`pageBoundArguments`): a page tool's arguments, `webpane_open`'s address and `webpane_act`'s text; `set_site_level`, `webpane_point` and the reading tools send nothing to a site.
- **Not yet.** Key presses other than typing, dragging, and controls Chromium's tree can't describe, like canvas. Desktop control as a fallback, with the user's OK each time, waits on SKK-42.

## What a site may reach

There are three separate permissions. Granting one never grants another.

1. **Expose**: may this site offer its capabilities to the agent? One answer per origin covers both the page's own tools and the site's MCP server. The agent opening a site asks "Let the agent open tale.fyi and use what it offers?" with **This session** (the default), **Always** or **No**. A site the user navigates to in the pane offers nothing until granted; a banner asks. Grants are revoked from the pane or from Settings → Site access, and revocation takes effect in running chats at once (`acp/pageGrants.ts`).
2. **Execute**: may the agent run this tool? That's the level gate above. goose runs in `auto` mode in Skink and never sees a page's annotations, so the gate is the only thing that asks. An expose grant doesn't skip it.
3. **Disclose**: may the agent send personal context to this site? Defined, not built yet. Until it is, the app refuses page and fragment tool calls that carry recalled memory text, and marks site-server receipts that do (see [memory.md](memory.md#what-pages-can-reach)). Receipts (below) show what each site received.

A site's MCP server is added as `site_<host>` only with an expose grant, and only when it's on the page's own origin. It's removed when the pane leaves that origin, closes or loses its grant.

goose never reaches a site's server directly. It connects to a relay in the app's main process (`siteRelay.ts`), which listens on a random path on `127.0.0.1` behind a bearer token, is bound to the window that opened it, and forwards only to that one site URL. goose adds its own context to every MCP message: the chat's ID, the path of its working folder (which usually names the user's account), a call ID and, with tracing on, a trace ID. The relay removes all of it. It keeps only `progressToken` in a message's `_meta` (an allowlist, so anything goose adds later is dropped too), and forwards only MCP's transport headers, never goose's user agent or a cookie. It doesn't follow redirects. The site still sees what any request carries, such as the user's IP address.

Tools are dropped when their document goes away: on navigation, on a change of origin, when the page is destroyed and when the grant is revoked. Each call is pinned to the document the agent was shown. A call that arrives after that document is gone fails; it never runs on whatever registered the same name since. A page's tool annotations, such as `readOnlyHint`, are its own claim: the app validates them but doesn't offer them to goose, because goose's Smart approve mode runs a tool marked read-only without asking. Tool results are untrusted page content.

MCP App fragments come from extensions the user installed, so their tools are offered without an origin grant.

## Receipts

Every time the agent sends something to a site, the app records a receipt: which site, and exactly what it received (`acp/siteReceipts.ts`). Three things count:

- **A page tool call**, recorded by the registry as it hands the call to the page, with the arguments the page gets. Fragment tools get no receipt: they belong to an installed extension, not a site.
- **A visit**: the agent opening a page, recorded once it has loaded. The site sees the visit and its URL; if it redirects to another site, that site gets a visit receipt too.
- **A call to the site's own MCP server.** The app learns of it from the chat's tool call stream (`acp/siteServerReceipts.ts`), and records the arguments goose reported once the call has run. Calls the user declined, calls cancelled while awaiting approval, and replays of a loaded chat aren't recorded. goose reports nothing when a call goes out, and fails calls it blocks itself (an earlier "Always deny", its own checks) without asking the app, so a failed call is shown as one the site may have received. goose's own context (chat ID, working folder, call and trace IDs) never reaches the site: the relay removes it (see [What a site may reach](#what-a-site-may-reach)).

In the chat, each such step shows "tale.fyi received: …". Below it, a collapsed **What stayed with you** section shows what the agent had to work with: the request that started the turn, how much of the conversation came before, the memories it recalled for that turn and where each came from, and which sites it had called earlier, since what they returned was available to it. Tool steps don't count as conversation. It makes no claim about which of these led to the call; the agent's reasoning isn't visible to the app.

Settings → What sites received lists everything each site has received. It's kept on this computer, up to 500 entries per site, until the user clears that site.

Receipts cover what the agent sends, and the chat says so ("The agent sent tale.fyi only what is listed above"). They don't cover what a site learns some other way: what any request carries, such as cookies and headers, or the user browsing it in the pane. Two identical calls in one chat (same tool, same arguments) show the same receipt.

## Accepted risk

goose stores the pages server's bearer token in the session's extension record. It's only valid on `127.0.0.1` and changes every time the app starts, so a stored value is useless after a restart.
