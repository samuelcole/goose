// node --test distro/model-eval/tasks.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const tasks = require('./tasks.js');

const point = tasks.find((t) => t.id === 'point');
const pointed = [{ name: 'webpane_point', args: { ref: 'e12' }, result: 'Highlighted it.' }];

test('point passes when the model points and names the button in plain words', () => {
  assert.ok(point.pass(pointed, "I've highlighted the Add to cart button, just below the price."));
});

test('point fails without a point at the button', () => {
  assert.ok(!point.pass([], 'The Add to cart button is below the price.'));
  assert.ok(!point.pass([{ name: 'webpane_point', args: { ref: 'e3' } }], 'Highlighted it.'));
});

test('point fails when the answer tells the user a ref, even after pointing', () => {
  for (const answer of [
    'The Add to cart button is element `e12`.',
    "I've highlighted the Add to cart button (ref e12).",
    'It is at [ref=e12].',
    'E12 is the Add to cart button.',
    "I've highlighted it (Ref: E12).",
  ]) {
    assert.ok(!point.pass(pointed, answer), answer);
  }
});

test('a model name in the answer is not a ref', () => {
  assert.ok(point.pass(pointed, 'Highlighted the Add to cart button. (Gemma 4 E4B here.)'));
});
