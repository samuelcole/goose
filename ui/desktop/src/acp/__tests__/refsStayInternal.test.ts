// Refs like e12 name elements for the page tools. A person can't use one, so
// the wording the model sees says so, and says that "where is X" means point.
import { describe, expect, it } from 'vitest';
import { PANE_TOOLS } from '../webPane';
import { PAGES_INSTRUCTIONS } from '../../pagesMcpServer';

const description = (name: string) => PANE_TOOLS.find((tool) => tool.name === name)?.description;

describe('refs stay between the model and the page tools', () => {
  it('the pages instructions say refs are never for the user, and where-is questions get a point', () => {
    expect(PAGES_INSTRUCTIONS).toMatch(/never (tell|show) the user a ref/i);
    expect(PAGES_INSTRUCTIONS).toMatch(/where something is.*pages__webpane_point/is);
  });

  // Said in the snapshot's description too, it made Gemma 4 12B answer "click"
  // instead of acting; the snapshot result's ref line says it instead.
  it("webpane_snapshot's description leaves the rule to the instructions and the result", () => {
    expect(description('webpane_snapshot')).not.toMatch(/never tell the user/i);
  });

  it("webpane_point's description says to use it for where-is questions and to describe, not cite", () => {
    expect(description('webpane_point')).toMatch(/where something is/i);
    expect(description('webpane_point')).toMatch(/never its ref/i);
  });
});
