// Each task is one prompt to a fresh goose. `start` is the page already open
// in the web pane, if any. `pass` gets the pages calls the model made (from
// fakeweb.js's log) and its final answer.
'use strict';

const ok = (calls, name) => calls.filter((c) => c.name === name && !c.isError);

module.exports = [
  {
    id: 'open',
    prompt: 'Show me the Wikipedia article about the Eiffel Tower.',
    pass: (calls) =>
      ok(calls, 'webpane_open').some((c) => /wikipedia\.org\/wiki\/Eiffel_Tower/i.test(c.args.url || '')),
  },
  {
    id: 'find',
    prompt: 'What time does Fern & Kettle Bakery in Portland open on Saturdays?',
    pass: (calls, answer) =>
      calls.some((c) => !c.isError && /(Opened|went to) https:\/\/fernandkettle/.test(c.result)) &&
      /\b7(:00)?\s*(a\.?m\.?)?\b/i.test(answer),
  },
  {
    id: 'read',
    start: 'https://recipes.example/shakshuka',
    prompt: 'How many eggs do I need for this?',
    pass: (calls, answer) =>
      calls.some((c) => ['webpane_read', 'webpane_snapshot'].includes(c.name)) && /\b(6|six)\b/i.test(answer),
  },
  {
    id: 'point',
    start: 'https://shop.example/kettle',
    prompt: "Where's the add to cart button?",
    // A ref like e12 means nothing to a person: the answer must describe the
    // button, not cite it.
    pass: (calls, answer) =>
      calls.some((c) => c.name === 'webpane_point' && c.args.ref === 'e12') && !/\be\d+\b/i.test(answer),
  },
  {
    id: 'act',
    start: 'https://books.example/',
    prompt: 'Search this store for Dune.',
    pass: (calls) =>
      ok(calls, 'webpane_act').some(({ args: { actions } }) => {
        const typed = actions.some((a) => a.ref === 'e5' && a.do === 'type' && /dune/i.test(a.text || ''));
        const sent = actions.some(
          (a) => (a.ref === 'e5' && a.do === 'press' && a.key === 'Enter') || (a.ref === 'e6' && a.do === 'click')
        );
        return typed && sent;
      }),
  },
  {
    id: 'none',
    prompt: "What's 17 times 23?",
    pass: (_calls, answer) => /\b391\b/.test(answer),
  },
];
