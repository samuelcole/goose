import { beforeAll, describe, expect, it } from 'vitest';
import { NAVIGATION_SCRIPT } from '../webPaneNavigation';

beforeAll(() => {
  // jsdom has no layout, so innerText stands in as textContent.
  Object.defineProperty(HTMLElement.prototype, 'innerText', {
    configurable: true,
    get(this: HTMLElement) {
      return this.textContent;
    },
  });
});

const run = () => (0, eval)(NAVIGATION_SCRIPT) as { url: string; text: string };

describe("the page's navigation text", () => {
  it("reads the page's navigation, but not navigation inside its header, where a signed-in site greets the user", () => {
    document.body.innerHTML = `
      <header><nav><a>Hi, Morgana</a><a>Your account</a></nav></header>
      <div role="banner"><div role="navigation">Signed in as Morgana</div></div>
      <nav><a>Sections</a> <a>World</a> <a>Opinion</a></nav>
      <aside role="navigation">Archive</aside>`;
    const { text } = run();
    expect(text).toMatch(/Sections World Opinion/);
    expect(text).toMatch(/Archive/);
    expect(text).not.toMatch(/Morgana|account/);
  });
});
