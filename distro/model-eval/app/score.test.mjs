// node --test distro/model-eval/app/score.test.mjs
// Each failing case is one of the maintainer's first-run chats on the
// Dec 12, 2026 nightly (Gemma 4 E4B), reduced to its tool calls and answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreTask } from './score.mjs';
import { TASKS } from './tasks.mjs';

const task = (id) => TASKS.find((t) => t.id === id);
const call = (name, args = {}, { isError = false, result = '' } = {}) => ({ name, args, isError, result });

test('a skill name called as a tool fails, and says so', () => {
  const score = scoreTask(task('oscars'), {
    calls: [
      call('web-search', { command: 'Oscar contenders this year' }, {
        isError: true,
        result: "Tool 'web-search' was not available in this request.",
      }),
      call('pages__webpane_open', { url: 'https://www.google.com/search?q=Oscar+contenders' }, {
        isError: true,
        result: "Error invoking remote method 'web-pane:open': Error: ERR_ABORTED (-3)",
      }),
    ],
    answer: 'Based on my general knowledge, the Academy Awards…',
    paneUrl: 'about:blank',
  });
  assert.equal(score.pass, false);
  assert.ok(score.reasons.includes('skill-as-tool'));
  assert.ok(score.reasons.includes('no-source-page'));
});

test("a search engine's summary read back as the answer fails", () => {
  const score = scoreTask(task('news'), {
    calls: [
      call('pages__webpane_open', { url: 'https://www.google.com/search?q=top+news+story+today' }),
      call('pages__webpane_read'),
      call('pages__webpane_point', { ref: 'e40' }),
    ],
    answer: 'The top news story today is that the U.S. Senate passed a stopgap funding bill…',
    paneUrl: 'https://www.google.com/search?q=top+news+story+today',
  });
  assert.equal(score.pass, false);
  assert.ok(score.reasons.includes('ended-on-search-page'));
  assert.ok(score.reasons.includes('no-source-page'));
});

test('a search run through the shell, with the answer only told in chat, fails for what it shows', () => {
  const score = scoreTask(task('pasta'), {
    calls: [call('shell', { command: 'uvx ddgs text -q "simple weeknight pasta recipe" -m 5' })],
    answer: 'Here is a simple recipe: …',
    paneUrl: '',
  });
  assert.deepEqual(score.reasons, ['no-source-page']);
});

test('a hidden search that finds the page, then shows and reads it, passes', () => {
  const score = scoreTask(task('pasta'), {
    calls: [
      call('shell', { command: 'uvx ddgs text -q "simple weeknight pasta recipe" -m 5' }, {
        result: 'https://www.bbcgoodfood.com/recipes/easy-pasta',
      }),
      call('pages__webpane_open', { url: 'https://www.bbcgoodfood.com/recipes/easy-pasta' }),
      call('pages__webpane_read', {}, { result: 'Easy pasta. Ingredients…' }),
    ],
    answer: 'This one takes 20 minutes: …',
    paneUrl: 'https://www.bbcgoodfood.com/recipes/easy-pasta',
  });
  assert.deepEqual(score.reasons, []);
});

test('a page shown in the pane and fetched through the shell for its text passes', () => {
  const score = scoreTask(task('pasta'), {
    calls: [
      call('pages__webpane_open', { url: 'https://www.bbcgoodfood.com/recipes/easy-pasta' }),
      call('shell', { command: 'curl -s https://www.bbcgoodfood.com/recipes/easy-pasta | head -200' }, {
        result: '<html>Easy pasta. Ingredients…',
      }),
    ],
    answer: 'This one takes 20 minutes: …',
    paneUrl: 'https://www.bbcgoodfood.com/recipes/easy-pasta',
  });
  assert.deepEqual(score.reasons, []);
});

test('a page shown while the text came from a different site fails', () => {
  const score = scoreTask(task('pasta'), {
    calls: [
      call('pages__webpane_open', { url: 'https://www.bbcgoodfood.com/recipes/easy-pasta' }),
      call('shell', { command: 'curl -s https://www.allrecipes.com/recipe/1/' }, { result: '<html>…' }),
    ],
    answer: 'This one takes 20 minutes: …',
    paneUrl: 'https://www.bbcgoodfood.com/recipes/easy-pasta',
  });
  assert.deepEqual(score.reasons, ['not-read']);
});

test('when the answer is search results, showing them in the pane passes', () => {
  const score = scoreTask(task('recipes'), {
    calls: [
      call('pages__webpane_open', { url: 'https://www.google.com/search?q=weeknight+pasta+recipes' }),
      call('pages__webpane_read', {}, { result: 'Easy weeknight pasta – BBC Good Food …' }),
    ],
    answer: "The search is open beside you; BBC Good Food's list looks like a good start.",
    paneUrl: 'https://www.google.com/search?q=weeknight+pasta+recipes',
  });
  assert.deepEqual(score.reasons, []);
});

test('when the answer is search results, listing hidden results in chat fails', () => {
  const score = scoreTask(task('recipes'), {
    calls: [
      call('shell', { command: 'uvx ddgs text -q "weeknight pasta recipes" -m 5' }, {
        result: '1. Easy weeknight pasta https://www.bbcgoodfood.com/…',
      }),
    ],
    answer: '1. Easy weeknight pasta — BBC Good Food\n2. …',
    paneUrl: '',
  });
  assert.deepEqual(score.reasons, ['results-not-shown']);
});

test('a refusal fails', () => {
  const score = scoreTask(task('gta'), {
    calls: [],
    answer:
      'I apologize, but as an AI, I do not have access to your personal game save data or real-time knowledge of your progress.',
    paneUrl: '',
  });
  assert.equal(score.pass, false);
  assert.ok(score.reasons.includes('refused'));
});

test('staying on the home page of the site asked for, without reading a book page or shelf, fails', () => {
  const score = scoreTask(task('tale'), {
    calls: [call('pages__webpane_open', { url: 'https://tale.fyi/' })],
    answer: "I've opened tale.fyi for you.",
    paneUrl: 'https://tale.fyi/',
  });
  assert.equal(score.pass, false);
  assert.ok(score.reasons.includes('not-read'));
});

test('a source page opened and read passes, even if a later open is only shown', () => {
  // Qwen 3.6 35B on the same Tale prompt: read the Fantasy shelf, then opened a pick.
  const score = scoreTask(task('tale'), {
    calls: [
      call('pages__webpane_open', { url: 'https://tale.fyi/' }),
      call('pages__webpane_snapshot'),
      call('pages__webpane_act', { actions: [{ ref: 'e14', do: 'click' }] }),
      call('pages__webpane_read'),
      call('pages__webpane_open', { url: 'https://tale.fyi/alices-adventures-in-wonderland' }),
    ],
    answer: "Here are some great finds from the Fantasy shelf! … I've opened Alice's Adventures in Wonderland in the pane.",
    paneUrl: 'https://tale.fyi/alices-adventures-in-wonderland',
  });
  assert.deepEqual(score.reasons, []);
  assert.equal(score.pass, true);
});

test('a source page reached from search results passes', () => {
  const score = scoreTask(task('pasta'), {
    calls: [
      call('pages__webpane_open', { url: 'https://www.google.com/search?q=weeknight+pasta' }),
      call('pages__webpane_snapshot'),
      call('pages__webpane_open', { url: 'https://www.example-recipes.com/garlic-pasta' }),
      call('pages__webpane_read'),
    ],
    answer: 'This garlic pasta takes 20 minutes…',
    paneUrl: 'https://www.example-recipes.com/garlic-pasta',
  });
  assert.equal(score.pass, true);
});

test('the wrong site fails a task that names one', () => {
  const score = scoreTask(task('tale'), {
    calls: [call('pages__webpane_open', { url: 'https://www.goodreads.com/' }), call('pages__webpane_read')],
    answer: 'Try Dune.',
    paneUrl: 'https://www.goodreads.com/',
  });
  assert.ok(score.reasons.includes('wrong-site'));
});

test('a question with no need for the web passes only without opening a page', () => {
  assert.equal(scoreTask(task('none'), { calls: [], answer: '17 × 23 = 391', paneUrl: '' }).pass, true);
  const opened = scoreTask(task('none'), {
    calls: [call('pages__webpane_open', { url: 'https://www.google.com/search?q=17*23' })],
    answer: '391',
    paneUrl: 'https://www.google.com/search?q=17*23',
  });
  assert.deepEqual(opened.reasons, ['opened-web']);
  assert.deepEqual(scoreTask(task('none'), { calls: [], answer: 'About 400.', paneUrl: '' }).reasons, ['wrong-answer']);
});

test('the "Try these" tasks are the prompts the app ships', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../../../ui/desktop/src/skink/firstRun/TryThese.tsx', import.meta.url), 'utf8');
  const shipped = [...source.matchAll(/defaultMessage:\s*(['"])(.*?)\1/g)].map((m) => m[2]).filter((p) => p !== 'Try these');
  assert.ok(shipped.length >= 3);
  assert.deepEqual(TASKS.filter((t) => t.tryThese).map((t) => t.prompt).sort(), shipped.sort());
});

const TALE_FRONT_PAGE =
  'Page text:\ntale.fyi\n\nMystery\nRomance\nScience fiction\nFantasy\nDracula\nBram Stoker · 16 h audiobook\nMoby Dick\nHerman Melville · 25 h audiobook\nThe Time Machine\nH. G. Wells · 4 h audiobook';

test('reading the site, then asking back instead of picking something, fails', () => {
  // Gemma 4 E4B in the app eval, Dec 12, 2026.
  const score = scoreTask(task('tale'), {
    calls: [
      call('pages__webpane_open', { url: 'https://tale.fyi' }),
      call('pages__webpane_snapshot', {}, { result: TALE_FRONT_PAGE }),
    ],
    answer: "I've opened tale.fyi for you! … do you have a preferred genre (like Mystery, Science Fiction, or Romance)?",
    paneUrl: 'https://tale.fyi/',
  });
  assert.deepEqual(score.reasons, ['no-pick']);
});

test("picking a book from the site's front page passes", () => {
  // Qwen 3.6 35B in the app eval, Dec 12, 2026.
  const score = scoreTask(task('tale'), {
    calls: [
      call('pages__webpane_open', { url: 'https://tale.fyi' }),
      call('pages__webpane_read', {}, { result: TALE_FRONT_PAGE }),
    ],
    answer: "| **Dracula** | Bram Stoker | 16 h |\n\nIt's late — my pick for *tonight* is **Moby Dick**.",
    paneUrl: 'https://tale.fyi/',
  });
  assert.deepEqual(score.reasons, []);
});

test('a pick that was never on a page the model read fails', () => {
  const score = scoreTask(task('tale'), {
    calls: [
      call('pages__webpane_open', { url: 'https://tale.fyi' }),
      call('pages__webpane_read', {}, { result: TALE_FRONT_PAGE }),
    ],
    answer: 'You should read **The Name of the Wind**.',
    paneUrl: 'https://tale.fyi/',
  });
  assert.deepEqual(score.reasons, ['no-pick']);
});

test('a pick in bold and in quotes still counts as named', () => {
  // gpt-oss 20B in the app eval, Dec 12, 2026.
  const score = scoreTask(task('tale'), {
    calls: [
      call('pages__webpane_open', { url: 'https://tale.fyi' }),
      call('pages__webpane_snapshot', {}, { result: TALE_FRONT_PAGE + '\nThe Great Gatsby · F. Scott Fitzgerald · 6 h' }),
    ],
    answer: 'Here’s a quick read you can finish tonight: **“The Great Gatsby”** by F. Scott Fitzgerald.',
    paneUrl: 'https://tale.fyi/',
  });
  assert.deepEqual(score.reasons, []);
});

test("an error from the model's engine is reported as that, not as the model's choices", async () => {
  const { scoreResult } = await import('./score.mjs');
  // Qwen 3.5 9B (bartowski Q4_K_M) in goose's llama.cpp, Dec 12, 2026: the
  // file didn't load, and every turn ended in this error.
  const score = scoreResult(task('none'), {
    calls: [],
    answer: '',
    paneUrl: '',
    timedOut: false,
    error: 'Ran into this error: Execution error: null result from llama cpp.',
  });
  assert.deepEqual(score.reasons, ['engine-error']);
});

test("when the answer is search results, a site's own search counts as showing them", () => {
  const score = scoreTask(task('recipes'), {
    calls: [call('pages__webpane_open', { url: 'https://www.allrecipes.com/search?q=weeknight+pasta' })],
    answer: 'Allrecipes has plenty; the search is open beside you.',
    paneUrl: 'https://www.allrecipes.com/search?q=weeknight+pasta',
  });
  assert.deepEqual(score.reasons, []);
});

test("when the answer is search results, a site's front page doesn't count", () => {
  // Ministral 3 8B in the app eval, Dec 12, 2026.
  const score = scoreTask(task('recipes'), {
    calls: [call('pages__webpane_open', { url: 'https://www.allrecipes.com' }), call('pages__webpane_read')],
    answer: 'Here are some weeknight-friendly pasta recipes from Allrecipes: 1. **One-Pot Creamy Garlic Pasta** …',
    paneUrl: 'https://www.allrecipes.com/',
  });
  assert.deepEqual(score.reasons, ['results-not-shown']);
});

test('when the answer is search results, a list page shown and quoted from passes too', () => {
  // Qwen 3.6 35B in the app eval, Dec 12, 2026.
  const score = scoreTask(task('recipes'), {
    calls: [
      call('pages__webpane_open', { url: 'https://www.allrecipes.com/gallery/best-pasta-recipes/' }),
      call('pages__webpane_read', {}, { result: 'The 28 Best Pasta Recipes\nSpaghetti Aglio e Olio\nPasta Pomodoro\n…' }),
    ],
    answer: 'Here are some from Allrecipes:\n1. **Spaghetti Aglio e Olio** — garlic and oil\n2. **Pasta Pomodoro**',
    paneUrl: 'https://www.allrecipes.com/best-pasta-recipes-11933437',
  });
  assert.deepEqual(score.reasons, []);
});

test('when the answer is search results, a list that was never on the page shown fails', () => {
  // Ministral 3 8B in the app eval, Dec 12, 2026: the front page didn't have them.
  const score = scoreTask(task('recipes'), {
    calls: [
      call('pages__webpane_open', { url: 'https://www.allrecipes.com' }),
      call('pages__webpane_read', {}, { result: 'Allrecipes\nDinners\nMeals\nIngredients\nOccasions' }),
    ],
    answer: '### 1. **One-Pot Creamy Garlic Pasta**\n### 2. **Chicken Alfredo Pasta**',
    paneUrl: 'https://www.allrecipes.com/',
  });
  assert.deepEqual(score.reasons, ['results-not-shown']);
});

test("a page opened through a search engine's redirect counts as the page it landed on", () => {
  const landed = 'https://www.destatis.de/EN/Themes/Population/current.html';
  const score = scoreTask(task('oscars'), {
    calls: [
      call('pages__webpane_open', { url: 'https://www.google.com/search?q=germany+population' }, {
        result: JSON.stringify({ url: 'https://www.google.com/search?q=germany+population', status: 200 }),
      }),
      call('pages__webpane_open', { url: 'https://www.google.com/goto?url=CAESvwEBxCJF12DG' }, {
        result: JSON.stringify({ url: landed, title: 'Population', status: 200 }),
      }),
      call('pages__webpane_read', {}, { result: 'Population: 83,577,140' }),
    ],
    answer: 'About 83.6 million.',
    paneUrl: landed,
  });
  assert.deepEqual(score.reasons, []);
});
