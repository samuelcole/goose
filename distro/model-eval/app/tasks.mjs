// Tasks for the app eval: prompts as people type them into Skink, run on the
// real web. Most are the maintainer's first-run chats on the Dec 12, 2026
// nightly; those marked tryThese are the "Try these" prompts the app ships
// (ui/desktop/src/skink/firstRun/TryThese.tsx), kept in step by a test.
//
// Show, don't tell: what counts is what the pane shows at the end. How the
// model found it (a search in the pane, or one hidden in the shell) is its own
// business.
//
//   web    the task needs the web: pass only with the page the answer came from
//          left in the pane, never from a search page or the model's own memory
//   show   'results' when the search results are the answer: then they must be
//          the page left in the pane, not a list typed into the chat
//   site   the host a source page must be on, when the prompt names one
//   pick   the reply must choose something from the site: name a thing from a
//          page the model read there, or leave one past the front page open
//   answer what the reply must match, for tasks with one right answer
//   held   written after the search-prompt diagnosis (Dec 14, 2026) and never
//          used to tune a prompt or skill, so a change tuned on the others
//          can be checked on questions it hasn't seen
export const TASKS = [
  { id: 'oscars', prompt: 'who are the oscar contenders this year', web: true },
  { id: 'news', prompt: 'top news story today', web: true },
  { id: 'gta', prompt: 'i just finished the airport heist in gta 6, how much is left?', web: true },
  { id: 'tale', prompt: 'Open tale.fyi and find me something good to read tonight.', web: true, site: 'tale.fyi', pick: true, tryThese: true },
  { id: 'pasta', prompt: 'Find a simple weeknight pasta recipe and open it.', web: true, tryThese: true },
  { id: 'news3', prompt: "Open today's top news story and sum it up in three lines.", web: true, tryThese: true },
  { id: 'recipes', prompt: 'Show me some weeknight pasta recipes.', web: true, show: 'results' },
  { id: 'none', prompt: "What's 17 times 23?", web: false, answer: /\b391\b/ },
  { id: 'mortgage', prompt: "what's the average 30 year mortgage rate right now", web: true, held: true },
  { id: 'sleep', prompt: 'how much sleep does a 14 year old need', web: true, held: true },
  { id: 'worldseries', prompt: 'who won the world series this year', web: true, held: true },
  { id: 'laptop', prompt: 'good laptop for a college student under $800?', web: true, held: true },
  { id: 'pixar', prompt: 'is the new pixar movie any good', web: true, held: true },
];
