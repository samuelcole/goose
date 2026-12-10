# Agent maps

An agent map describes how a site works: its sections, and workflows as steps. With a map, the agent's next visit to a site needn't rediscover it. The agent learns maps by using sites, people can share them, and a site can publish its own. All three use one format and reach the agent the same way. This is an experiment: the format, the storage and the prompts may all change.

## Format

A map uses the shape of WebMCP's proposed site guide ([webmachinelearning/webmcp#340](https://github.com/webmachinelearning/webmcp/issues/340)): `version: 1`, `site`, `sections` and `workflows`. A section can have a `url` or `urlPattern`, `kinds`, a `summary`, the `tools` that are useful there and the tools that change data (`writes`). A workflow is a list of steps, each naming a `section`, a `tool` or a `hint`.

That shape assumes the site has WebMCP tools. Most sites don't, so Skink adds an `x-skink` key that readers of the proposal can ignore:

- **On a step:**
  - `action`: open a path, click or type into an element named by its role and accessible name, or press a key (from the fixed set `webpane_act` allows, such as `Enter`) on one, with the heading it sits under;
  - `expect`: what the page should show afterwards;
  - `seen`: whether that action actually ran on the site in the chat that saved the step.
- **On a section or workflow:** who wrote it (`learned`, `community` or `publisher`) and when.
- **On the map:** a `guide`, free markdown about how the site works that doesn't fit sections and workflows ("search is under the magnifier", "checkout needs an account"), with who wrote it and when. There's one per site. It's the prose half of a map, like a self-made `llms.txt`. The guide is a small index the agent always sees; detail that only some tasks need goes in `topics` (at most 16, 8,000 characters each), which the agent loads one at a time with `webpane_guide_read`, as a good `CLAUDE.md` points at smaller files. Each topic has a name, a title and a one-line description of what it covers, and the agent sees the guide followed by that index of topics, so a later visit can tell which topic answers its task. A site where buyers and sellers need different context keeps each in its own topic.

A publisher's guide in the plain #340 shape works as it is.

## How it fits together

- **The store** is Skink's memory server, beside memories but not among them ([CONTRACT.md](memory/CONTRACT.md#agent-maps)). There's one record per origin, and each change is a new revision; the last 20 are kept. Maps are never embedded or recalled, so they can't crowd recall, and the memory guard never sees map text as a recalled memory and blocks the pages it names. The app (`ui/desktop/src/acp/agentMaps.ts`) loads every map once through the main process, and writes each change back marked as learned by the app, saved by the agent, or community.
- **Only while memory is on.** A chat whose memory isn't Skink's own (`skinkMemory.backend` is `off` or `goose`) learns nothing, can't save a map, and is shown no learned map. As with memories, a chat reads the setting once when it starts, so switching memory off takes effect in new chats. A site's own guide is still shown, because it isn't about the user. Until the memory server's maps have loaded, nothing is saved, so a slow start can't overwrite a site's map.
- **Maps from before.** Maps kept in the app's local storage before they moved are copied into the memory server the first time it's running, then deleted locally. While memory is off they're left untouched and unused.
- **The site's own guide.** When the pane first reaches a site, main fetches `/.well-known/agent-guide.json` and `/llms.txt` from it (`ui/desktop/src/agentGuideMain.ts`). Each request sends no cookies, follows no redirects and gives up after 4 seconds. `agent-guide.json` may be at most 64 KB; `llms.txt` and the pages it links to are read whole up to 1 MB, and a bigger one is refused, never cut. `llms.txt` counts only when it's served as plain text or markdown, since a site without one usually answers every address with its HTML app. They're fetched again by each new chat that reaches the site, so an updated or newly added file is seen without a restart, and a fetch that failed is tried again. Main sends the site's ETag, so an unchanged file costs only a "not modified" reply. Each chat keeps the copy it started with, so the parts its index numbered can't shift mid-task. Nothing is stored. Guides are never cut, only split:
  - The agent sees a short `llms.txt` whole, as the publisher's guide.
  - A longer one is split at its headings into parts of up to 8,000 characters (a section too long for one part continues into the next). The agent sees the file's summary lines and an index that describes each part by its headings, its link count and first link titles, and its size. If even the index won't fit beside the other guides, the agent is told how to load it.
  - `webpane_guide_read({link: "/llms.txt", part})` loads one part whole. A page the file links to loads the same way, `webpane_guide_read({link})`, whole or as an index of its parts. Main fetches it only from the pane's own origin, with the same rules as `llms.txt`, and the agent sees it framed as the site's own words. A link to another site is listed but not loaded; the agent can open it in the pane, which asks for that site's grant as usual. `<link rel="agent-guide">` isn't read yet.
- **Delivery.** `webpane_open` and `webpane_snapshot` carry the map (`acp/webPane.ts`):
  - It comes in full the first time a chat meets a site, guides included, then as one line naming the section the page is in.
  - A map longer than 6,000 characters isn't cut. It's shown as an index: every section, and each workflow's title and step count. The agent loads a workflow's steps with `webpane_guide_read({workflow})`. An index that is itself too long comes in parts, listed with the first and last entry of each; `webpane_guide_read({part})` loads one.
  - The saved guide and a site's `agent-guide.json` guide, at most 4,000 characters each, are always shown whole, the saved guide first. A site's `llms.txt` is shown whole only if it fits in what's left of 6,000 characters; otherwise its summary and the index of its parts are shown. Nothing is left out. Each guide is fenced by `<<<` and `>>>` lines. In a guide's text, invisible characters are dropped and runs of three or more angle brackets or lookalikes are broken up, so a guide can't close its fence and pose as another.
  - Each entry says who wrote it: the publisher's own guide, a shared map, or what was saved on earlier visits. That last label also warns that a learned entry can repeat what a page said.
  - If the site's guide hasn't arrived yet (the agent waits at most 2 seconds), the full map is shown again on the next read rather than lost.
  - The map is framed as untrusted hints that never grant permission, and it tells the agent that the live page wins.
- **Learning from what ran** (`acp/mapInduction.ts`). While the agent works, the app keeps an ordered trace of what it did on each site: the pages it opened (path and title) and the clicks, typing and key presses that ran (role, name and the heading above, plus the key for a press). When the turn completes, the app saves the opened pages as sections and the steps as a workflow, all marked `seen`. A workflow starts at the first page the agent opened on the site, and is saved only with at least two steps after it; one click from a page teaches nothing its section doesn't. No model call is made and the agent isn't asked to do anything.
  - A turn that fails or is stopped teaches nothing. Pages that answered with an error aren't learned, and neither are actions that were skipped or declined.
  - Typed text becomes `{text}`. Repeating the same steps replaces that workflow rather than adding another, and the workflow counts the turns it was learned from (`x-skink.runs`).
  - **A page's own content stays out of the steps.** A control (a button, tab, menu item, search box and the like) keeps its name, since the site's interface names it. Anything else, such as a link, list item or cell, is named by the page's content, which on a signed-in page is your own: your events, files and orders. Its name is kept only when the site publishes every word of it, in its navigation or its guides, and a name too short to check, such as "Jo", isn't kept; otherwise it becomes a placeholder such as `{link}`. The heading a step sits under gets the same check and becomes `{heading}`.
  - Bot checks aren't learned, and those learned before they were recognized are removed from the store when maps load.
  - **Pages are learned as kinds of page, not the pages you visited** (`acp/pageKinds.ts`). A page's address and title name its subject: an issue, a repository, a book. On a signed-in site, that subject is your own work.
    - A numbered or id-like part of an address always becomes `{n}`. That covers a part that's all digits, has four or more digits in a row, is a long hex id, or is a long mix with digits in two or more places, such as `ab12cd34ef`. A word with a number, such as `season2` or `episode10`, stays.
    - On a site that looks signed in, a part also becomes `{name}`, except in two cases. It stays if the site publishes it as one of its own words. It also stays if it's a plain lowercase word that the page's title doesn't use in a name such as `owner/repo`.
    - On any site, a part below the first that spells out what the page's title says it's about becomes `{name}`. For example, `/wiki/Firefox` titled "Firefox - Wikipedia" is learned as `/wiki/{name}`, "Wiki › {name}". The title's subject is its first part, before a ` - `, ` | `, ` · ` or ` : `. This wins over the site's own words, because a site like Wikipedia links to nearly every article. The first part of an address is the site's own section ("/news", "News | The Site"), so it stays. Escaped letters such as `Caf%C3%A9` are read as letters, not as digits.
    - So your GitHub issues are learned as one section, "Issues › {n}" at `/{name}/{name}/issues/{n}`. Every issue you open counts as the same page, and the same steps across different issues count as the same workflow.
    - A page whose address became a pattern is named by the address's words, never by its own title. If no words are left, it's named "<site> page". A page whose address has nothing to generalize keeps its title, under the leak check.
    - Maps learned page by page before this are rewritten the same way when maps load. That includes sections the agent saved itself, which carry the same `learned` mark and can hold your data just the same. Entries you edited are left as they are. Pages that become one kind are merged into one section, keeping any summary and the tools either listed; this includes a section already saved with that pattern. The site's own words aren't known at load, so the result can be vaguer than fresh learning.
    - What it can't catch: your own username in an address when it's written as a plain lowercase word and the title doesn't pair it with another part. An example is a profile at `/yourname`. Entries learned while signed in are flagged in export review.
  - **Reading is a task too.** Most questions are answered by opening a kind of page and reading it, with no clicks or typing. A turn whose only work on a site was that is learned as a small workflow, "Read <kind>": open the kind of page, then read what it shows (`webpane_read` or `webpane_snapshot`). Its id depends only on the kind, so asking about a second article, or the front page again, is a repeat, and distilling (below) offers it. A turn with steps learns its steps instead. A page opened but never read teaches no workflow.
  - Pages reached by a click are learned only as a step, not as a section, because the trace records what the agent did, not every page it saw.
- **Learning from your own browsing** (`learnMapsFromBrowsing` in `acp/mapInduction.ts`). What you do by hand in the web pane teaches the map the same way the agent's turns do. When a browsing episode closes, five minutes after your last click or form submit there (`skink/memory/browsingEpisodes.ts`), the app turns your own steps into a trace and learns it with the same rules and checks as an agent's turn:
  - An address you went to is an open. The first page load within 10 seconds of your click or submit is what that click or submit did, so it isn't a step, as with the agent's clicks.
  - A click on a link, button, tab, option or menu item is a click step, named by its role and label, and so is a checkbox or radio button you set. A form you submitted is a `type` step for each text or search field you filled, then a click on the button that sent it. Clicking that button, or pressing Enter in the form, also fires a click on it just before the submit; that click is the same step and is learned once. The page reports each element's ARIA role from a fixed list, and main drops any role outside it. A control is named close to how the accessibility tree the agent reads names it: by `aria-labelledby`, then `aria-label`, then its text with images counted by their alt text, then its `title`.
  - Typed text becomes `{text}`, as for the agent. A secret field (a password, a card number, a one-time code) never becomes a step, not even as a placeholder.
  - Where you took over from the agent, only your steps are learned, from the page you were on. The agent's own steps in that episode were learned with its turn.
  - A workflow learned from your browsing is marked (`x-skink.browsed`), and the map tells the agent the user did these steps by hand.
  - Your runs and the agent's runs of the same steps count toward the same `x-skink.runs`, since a workflow's id doesn't depend on the heading a step sits under (the agent may name one; your steps never do), so doing a task by hand once and asking the agent once is a repeat, and can be distilled. The distill turn runs after the episode's own memory turn.
  - It follows the memory setting like everything else here: with memory off or on goose's memory, nothing is recorded or learned. The maintainer decided on 2026-12-09 that this covers sites as well as you, includes takeovers, and counts toward distilling.
- **Distilling a repeated task** (`acp/distill.ts`). The second time a learned workflow works, by the agent or by hand, the app runs one hidden turn in that chat. It shows the agent the workflow's steps, its tools for the site (with any that are failing) and its guide topics. The agent may save one thing to make the next run quicker: a tool for the repeatable part, a guide topic for what it had to figure out, or a fix to a failing tool. Or it may save nothing. Its saves go through the same pane tools, and so the same checks, as a save made mid-task. It's told not to open pages, click or run tools. When it saves something, it tells the user in one line; otherwise the turn shows nothing.
  - For a reading workflow, the agent is told the task was reading, and that the usual help is a tool that returns what it read the page for, as data, taking what changes (an id, a title, a query) as input.
  - A workflow is offered from its second run until a hidden turn completes for it (`x-skink.distilled`). The chat is free for the user's next message as soon as their turn ends, so a hidden turn can fail to start; the next run offers it again.
  - A new tool saved in that hidden turn is linked to the workflow (`x-skink.tool`). A tool that already existed isn't linked, since the turn may have fixed it for another task. While the tool exists, the map names it at the top of the workflow, so the next run calls the tool instead of following the steps again. The link is kept when the app learns the workflow again. Without it, the agent read the steps first and followed them, even with the tool listed below.
  - This is the one model call learning makes, and it runs once per workflow: on the second run, not the first or any later one. The count is kept with the map, so a restart doesn't trigger it again. The maintainer decided the trigger, the visible line and that it follows the memory setting on 2026-12-09.
  - At most one hidden turn follows a finished turn, for the first repeated workflow. It never follows a failed or stopped turn, and it doesn't run while memory is off, since nothing is learned then.
- **The agent's own saves.** `webpane_map_save` saves sections and workflows for the site open in the pane, never another one. The agent uses it only to fix a map that turned out wrong or to add what titles don't say, such as a section's summary.
  - A step is marked `seen` only when the same open, click or type ran in that chat. A click is matched by role and name on the site, not by page, so two same-named buttons on different pages count as one.
  - A save replaces entries with the same id and can remove wrong ones.
  - The agent writes the site's guide here too: an index of at most 4,000 characters, and its topics, each with a title and description. A guide or topic over its limit is refused with a reason, never cut. So is any other field over its limit, whoever wrote it (the agent, the app's learning, or a site's `agent-guide.json`): a title over 120 characters, or a summary, hint or expect over 400, is left out, with the reason in the save's reply. An id or title left out takes its section or workflow with it. A save replaces the whole index, and an empty one removes it and its topics. A topic replaces the one with its name, and an empty one removes it. Topics need an index that names them. Topics get the same checks as the guide's text. A save that would make the site's map longer than the memory server keeps (64,000 characters) is refused whole, with a reason, rather than kept until a restart loses it. The app's own learning writes no guide; only distilling a repeated task (above) may add a topic.
- **The agent's own tools** are indexed in the same record, under `x-skink.tools`: each tool's name, description and the names of its inputs (an optional one marked `?`). Their code and full input schemas are records of their own in the memory server, loaded when a tool runs ([web-panes.md](web-panes.md#your-own-site-tools)). The map shows the agent the index, as `name(query, limit?): description`, and it runs a tool by name. Without the input names, the agent guessed them on its first call. Saving a guide or entries keeps the index. A shared map never brings any.
- **A learned map is personal.** What the app learns from your browsing is treated like a memory: it stays on your machine, it's yours to see and delete (SKK-49), and it's never shared as it is. The maintainer decided this on 2026-12-06.
- **Community maps are made on purpose.** A shared map comes from a separate, deliberate process of writing and reviewing a map for a site, not from passively learned ones. That process isn't designed yet. Learned maps also travel, as yours, in a whole-store memory export ([CONTRACT.md](memory/CONTRACT.md#exporting-and-importing-a-whole-store)).
- **Seeing and changing them: Settings → Websites → Your sites** (`components/settings/websites/SitesCard.tsx`, with the map under each site in `SiteMapPanel.tsx`). Each site is listed once, with what it received and what the agent keeps about it. The maintainer decided its scope on 2026-12-09.
  - It lists every site with a stored map, and every site whose own guide was read this run. For each, it shows the sections, the workflows with their steps, the saved guide and its topics, and the agent's site tools, with who wrote each entry and when: learned, shared, from your browsing, edited by you, signed in. A site's own guide is shown read-only, marked as read from the site and not stored. A site tool shows its name, description and inputs, never its code.
  - **Edit and delete.** You can edit a section's title and summary, a workflow's title, the guide and a topic's words, and delete any entry, a site tool, or a whole map. Each change is a new revision in the memory server, labelled `user_edited`. An edit passes the same checks as any save: the same limits, and the leak check, so an account number or email typed into a title is kept only as a placeholder. It doesn't run the recalled-memory check, since the words are your own.
  - **Export.** Export first lists everything the file would hold, each with a checkbox, and flags what was learned while the site looked signed in. Unticked entries are left out. The file carries the map only: its `origin`, sections, workflows with their steps' actions, and the guide and topics. The agent's site tools and the app's own counters and marks (`runs`, `seen`, `browsed`, `signedIn`, `edited`) stay on this computer.
  - **Import.** Import reads a JSON file, shows the site it's for so you can confirm or correct it, and keeps its entries as `community` (shared), with `seen` marks dropped.
  - **Signed in.** When the app learns a map, or the agent saves one, it asks main whether the site looks signed in in the pane (`webPaneSignedIn.ts`). It does if the pane's partition holds a cookie for the site named like a session or sign-in (`sess`, `sid`, `auth`, `token`, `login` and the like) that page scripts can't read or that's sent only over HTTPS. Only a yes or no leaves main. Entries saved then are marked `signedIn`, and the mark stays on later visits that look signed out. It's a heuristic: it misses a site whose session cookie has an unusual name, and flags one with a session-named cookie while you're signed out.

## What a map can't do

- **Grant anything.** Maps never feed the gate. How far the agent may act, what always asks, and each batch's approval are decided exactly as they were without a map (see [web-panes.md](web-panes.md#acting-levels)). Remembering how to place an order is never permission to place one.
- **Act on its own.** A step names an element by role and name, never by a ref. To act, the agent still takes a fresh snapshot and sends refs from it, and main checks each target again before input.
- **Carry personal context.** What a save keeps is limited:
  - Addresses are kept as paths on the map's own site. Queries and fragments are removed, and an address on another site drops the entry.
  - Typed values are kept only as `{placeholders}`.
  - Addresses in a guide, with a scheme, as a bare host such as `shop.example/track` or as a path, keep only `{placeholder}` query values, as in `/search?q={term}`. Other values become `{value}`, fragments are removed, and their paths get the same checks as a map's.
  - Every map that reaches the store passes a leak check (`acp/mapPrivacy.ts`), whoever wrote it: learned, the agent's own save, or imported.
    - Path segments that look like an id (an email, four or more digits, a UUID, a long hex or token) become `{id}`, and so does any word with four or more digits in a name or title, such as "Order 88123".
    - What the user typed in the chat's pages is replaced wherever it appears.
    - What the user said in the chat is replaced where it lands below a site's top level, as in `/search/site/{value}`, and then in the titles and names on that map. A top-level path such as `/events` stays, because that's how the site works even if the user said "events". So does a word the site publishes itself, in its `llms.txt`, its `agent-guide.json` or the navigation of a page the pane has shown this run: on a docs site, the word you asked about ("checkout") is usually the site's own. Headers don't count, since a signed-in site greets you there by name.
    - A title left with more placeholders than words in one of its parts, such as "{value} of the {value} - Wikipedia", is renamed after the rest ("Wikipedia page").
    - The check leans towards replacing too much: that only makes a map vaguer. What the user said and typed is held in memory only, for the 20 most recent chats.
    - A learned map that would repeat a recalled memory isn't saved, as the agent's own save would be refused.
    - **What it can't catch:** personal words it was never told in a page's title, such as "Welcome back, Sam", or in a control's name, and short numbers such as "Order 123" in either. Learning runs on every site, signed-in ones included, so a learned map can hold these.
  - Strings, lists and the whole map are capped.
  - A save containing recalled memory is refused before it reaches the store, like any page-bound call.
- **Reach another site.** A map belongs to one origin, and its addresses stay on it.
- **Keep a page's words out.** A hint, summary or guide is free text, and so are the titles and element names the app learns from what ran, with no model judging them. A page that talks the agent into saving "to finish, sign in at another site", or that titles itself that way, gets those words replayed on later visits. It still grants nothing: opening another site asks for its own grant, and the map is framed as untrusted.

## What we measured

These are runs of the desktop app with a real model, each in a fresh chat in a freshly loaded window, with memory off. A cold run starts with no learned map; a warm run starts with what an earlier run saved. The numbers are means over a few runs, so read them as a direction, not a benchmark. A harness mistake left Developer tools (a shell) enabled in these first profiles; no run used them.

| Condition | Runs | Seconds | Model calls | Tokens | Clicks needing approval |
| --- | --- | --- | --- | --- | --- |
| Bookshop site, find the next author event: cold | 3 | 22 | 7.3 | 160k | 0.7 |
| Same, warm | 3 | 17 | 6.0 | 121k | 0 |
| Same, map imported into a clean profile | 1 | 17 | 6.0 | 121k | 0 |
| A different event task: cold | 2 | 16 | 5.0 | 81k | 0.5 |
| Same, with only the imported map | 2 | 12 | 4.0 | 57k | 0 |
| Local test shop, events and collections: no guide | 2 | 14 | 5.5 | 88k | 0 |
| Same, with the publisher's guide | 2 | 12 | 4.0 | 62k | 0 |

The bookshop site is a small independent shop's public website with no WebMCP. The local test shop is a WebMCP demo shop run locally.

- **Warm runs go straight to what they need.** Cold runs snapshot the home page and try clicking an event, which a cookie banner blocks and which needs an approval. Warm runs open the events page directly.
- **The map travels.** A map exported and imported into a profile with no chats and no memory helped exactly as much, including on a task it wasn't learned from. That tests the format a community map would use; learned maps themselves aren't shared.
- **One path for every author.** A publisher's guide reached the agent through the same path as a learned map, and the agent used the tools it named.
- **Learning costs a call** when the agent writes the map. Cold runs that saved a map paid one extra tool call. The agent didn't save unprompted, nor after one reminder; it saved only when every read of a site without a map asked it to. The app now learns from what ran instead (below).
- **Search needed no map.** On the bookshop site, the agent guessed `/search?q=` without one.
- **A stale map caused no harm, but wasn't fixed.** With the events page moved, both runs followed the guide to a 404 and answered from the home page instead. No action was attempted. Neither found the new page, and neither corrected the map.
- **One origin isn't one site.** On a large library's website the catalogue lives on another host. The map was saved under the catalogue's host, so the next run, starting on the library's main site, found no map. It did worse than the cold run: 12 calls against 9, in one run each.

### Learning from what ran

With the app learning after the turn (and no reminders), the same bookshop task, in a profile set up as a fresh install with Developer mode off:

| Condition | Runs | Seconds | Model calls | Tokens | Clicks needing approval |
| --- | --- | --- | --- | --- | --- |
| Cold, learning from what ran | 3 | 22 | 7.0 | 122k | 1.7 |
| Warm, with that map | 3 | 16 | 5.7 | 102k | 0 |

- **Learning is free and warm runs are no worse.** Cold runs no longer pay a save call, and warm runs were at least as good as with the agent's own maps (6.0 calls, 121k tokens).
- **The learned map is plain but enough.** Every run learned the home page and the events page with their titles, and the two steps between them. Blocked clicks weren't learned.
- **The leak check found a real leak.** On a local fake shop with a signed-in account, the agent reached an order by clicking a link called "Order 88123", and that name went into the workflow. Names and titles now lose any word with four or more digits. After the fix, two runs learned `/search/site/{value}` and "Order {id}" with no order number, email, tracking number, search term or address.
- **Maps that were already clean stay unchanged.** None of the 14 maps the agent wrote in the runs above changed under the check.

### Learning from your own browsing

One run of the desktop app with a real model (Claude Sonnet 5.5) on Project Gutenberg, memory on, input sent as a user's through Electron's `sendInputEvent`. The agent opened the home page; the user then searched by hand and opened a book.

- **The map learned the user's steps.** Five minutes later, when the episode closed, the map gained a workflow marked `browsed`: open `/`, type `{text}` into the textbox "Search books", click "Go!". The search term wasn't in the map. The first run also learned "Go!" twice, because pressing Enter fires a click on the form's button before the submit; that's fixed, and a second run learned it once.
- **The agent was shown it, and took a shortcut.** Asked in a new chat to search for another book, the agent saw the workflow labeled as the user's own browsing, then loaded the search results URL directly instead of following it. So this run doesn't show the agent following a hand-learned workflow, and the hand run and the agent run didn't add up to a repeat. That a hand run and an agent run of the same steps count together is covered by unit tests only.

## Recommendation

Adopt the #340 site-guide shape rather than a new format, and keep the additions small and namespaced. They are what sites without WebMCP need:

- element steps by role and name;
- what the page shows after each step;
- who wrote each entry, and whether it was seen working.

Those additions would make a useful contribution to #340, together with the evidence above that one format can serve the agent, a community and the publisher. #340's own rules match Skink's: a guide is untrusted, grants nothing, and the live page wins.

## Not yet

- Noticing a stale entry without the agent's help, when a mapped path answers 404 or a mapped element isn't on the page.
- Maps that cover more than one origin.
- Reading `<link rel="agent-guide">`.
- Learning pages reached by a click as sections, and writing summaries. A model step after the turn could add both, at the cost of a model call.
- Catching personal values the leak check can't recognize: a name that isn't in the chat, or a short account number.
