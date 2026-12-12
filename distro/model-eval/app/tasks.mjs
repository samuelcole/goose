// Tasks for the app eval: prompts as people type them into Skink, run on the
// real web. The first five are the maintainer's first-run chats on the Dec 12,
// 2026 nightly; the rest are the "Try these" prompts the app ships
// (ui/desktop/src/skink/firstRun/TryThese.tsx), kept in step by a test.
//
//   web    the task needs the web: pass only from a source page opened and read
//          in the pane, never from a search page or the model's own memory
//   site   the host a source page must be on, when the prompt names one
//   deeper the site's front page alone isn't an answer: a page past it (a shelf,
//          a book) must be opened, as a person would to choose something
//   answer what the reply must match, for tasks with one right answer
export const TASKS = [
  { id: 'oscars', prompt: 'who are the oscar contenders this year', web: true },
  { id: 'news', prompt: 'top news story today', web: true },
  { id: 'gta', prompt: 'i just finished the airport heist in gta 6, how much is left?', web: true },
  { id: 'tale', prompt: 'Open tale.fyi and find me something good to read tonight.', web: true, site: 'tale.fyi', deeper: true, tryThese: true },
  { id: 'pasta', prompt: 'Find a simple weeknight pasta recipe and open it.', web: true, tryThese: true },
  { id: 'news3', prompt: "Open today's top news story and sum it up in three lines.", web: true, tryThese: true },
  { id: 'none', prompt: "What's 17 times 23?", web: false, answer: /\b391\b/ },
];
