import { beforeEach, describe, expect, it } from 'vitest';
import { findPassage, findPassageScript } from '../webPanePassage';

function page(html: string): Document {
  document.body.innerHTML = html;
  return document;
}

describe('finding a quoted passage on the page', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('finds the element holding a passage that runs across inline tags', () => {
    const doc = page(
      '<h2>Isle of Neasied</h2><ul><li id="bridge">Past the fire, dash twice over the bridge southwest of the Tower. Save at <b>Obmuer Temple — Aganmi’s Camp</b>.</li><li>Other step</li></ul>'
    );
    const found = findPassage(
      doc,
      "dash twice over the bridge southwest of the Tower. Save at Obmuer Temple - Aganmi's Camp."
    );
    expect(found?.id).toBe('bridge');
  });

  it('ignores case, spacing and curly quotes', () => {
    const doc = page('<p id="p">Look for  Slate #4\n on the “low rock” in the corner.</p>');
    expect(findPassage(doc, 'look for slate #4 on the "low rock"')?.id).toBe('p');
  });

  it('finds the start of a passage the agent shortened with an ellipsis', () => {
    const doc = page('<p id="p">Pull the skeletons away before jumping to the sinking platform.</p>');
    expect(findPassage(doc, 'Pull the skeletons away … sinking platform')?.id).toBe('p');
  });

  it('points at the small element where the passage starts, not a whole long section', () => {
    const long = 'Filler text that goes on. '.repeat(100);
    const doc = page(
      `<section><p>${long}</p><p id="start">The third is reached after clearing Obmuer Temple.</p><p>You can activate the first two before crossing ${long}</p></section>`
    );
    expect(
      findPassage(doc, 'The third is reached after clearing Obmuer Temple. You can activate')?.id
    ).toBe('start');
  });

  it("returns nothing when the passage isn't on the page, or is too short to be one", () => {
    const doc = page('<p>Past the fire, dash twice over the bridge.</p>');
    expect(findPassage(doc, 'third gargoyle past Chef Gagi gate')).toBeNull();
    expect(findPassage(doc, '  ')).toBeNull();
    expect(findPassage(doc, 'th')).toBeNull();
  });

  it("doesn't match text in scripts or styles", () => {
    const doc = page(
      '<script>var guide = "the third lantern is here";</script><p id="p">Nothing about it.</p>'
    );
    expect(findPassage(doc, 'the third lantern is here')).toBeNull();
  });

  it('runs on its own as a script, with the passage passed in as data', () => {
    page('<p id="p">Look for Slate #4 on the low rock.</p>');
    const quote = 'Slate #4 on the low rock"); throw new Error("x';
    const script = findPassageScript(quote);
    expect(script).toContain(JSON.stringify(quote));
    // eslint-disable-next-line no-new-func
    expect(new Function(`return ${script}`)()).toBeNull();
    expect(
      // eslint-disable-next-line no-new-func
      (new Function(`return ${findPassageScript('Slate #4 on the low rock')}`)() as Element).id
    ).toBe('p');
  });
});
