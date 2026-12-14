import { describe, expect, it } from 'vitest';
import {
  isSearchResultsPage,
  outlineWithoutAiOverview,
  textWithoutAiOverview,
} from '../searchResults';

// Shaped like a Google results page as webpane_read sees it: the overview's
// answer, its source chips and its footer, then the results.
const RESULTS_TEXT = [
  'Skip to main content',
  'AI Mode',
  'All',
  'Images',
  'Videos',
  'Search Results',
  'AI Overview',
  'A teenager typically needs ',
  '[Highlight start]',
  '8 to 10 hours of sleep',
  '[Highlight end]',
  '. ',
  'Health Site',
  ' +1',
  'Why It Matters',
  'Videos help too.',
  'AI responses may include mistakes. Learn more',
  'Show all',
  'People also ask',
  'How much sleep does a teen need?',
  'Web results',
  'How Much Sleep Do I Need? (for Teens)',
  'https://health.example › teens › sleep',
  'Most teens need about 8 to 10 hours of sleep each night.',
].join('\n');

const RESULTS_OUTLINE = [
  '- document "teen sleep - Google Search"',
  '  - heading "Search Results" [level=1] [ref=e34]',
  '  - main [ref=e35]',
  '    - heading "AI Overview" [level=2] [ref=e36]',
  '      - strong [ref=e37]',
  '        - text "AI Overview"',
  '    - text "A teenager typically needs"',
  '    - strong [ref=e38]',
  '      - text "8 to 10 hours"',
  '    - heading "Why It Matters" [level=3] [ref=e40]',
  '    - button "Show more AI Overview" [expanded=false] [ref=e41]',
  '    - main [ref=e42]',
  '      - textbox "Ask anything" [ref=e43]',
  '    - heading "Web results" [level=2] [ref=e44]',
  '    - link "How Much Sleep Do I Need? health.example" [ref=e45]',
  '      - heading "How Much Sleep Do I Need?" [level=3] [ref=e46]',
  '  - contentinfo [ref=e50]',
].join('\n');

describe('isSearchResultsPage', () => {
  it.each([
    'https://www.google.com/search?q=teen+sleep',
    'https://www.google.com/search?q=teen+sleep&sei=abc',
    'https://google.co.uk/search?q=teen+sleep',
  ])('takes %s for a page of search results', (url) => {
    expect(isSearchResultsPage(url)).toBe(true);
  });

  it.each([
    'https://www.google.com/',
    'https://www.google.com/search',
    'https://www.google.com/sorry/index?continue=x',
    'https://maps.google.com/search?q=teen+sleep',
    'https://www.google.com.evil.example/search?q=x',
    'https://notgoogle.com/search?q=x',
    'https://www.bing.com/search?q=teen+sleep',
    'not a url',
  ])('leaves %s alone', (url) => {
    expect(isSearchResultsPage(url)).toBe(false);
  });
});

describe('textWithoutAiOverview', () => {
  it('drops the overview up to the next section of results', () => {
    const text = textWithoutAiOverview(RESULTS_TEXT);
    expect(text).not.toMatch(/8 to 10 hours of sleep\n/);
    expect(text).not.toMatch(/Why It Matters|AI responses may include mistakes|Videos help/);
    expect(text).toContain('[Google\'s AI Overview was here, left out.]');
    expect(text).toContain('Search Results\n[Google');
    expect(text).toContain('left out.]\nPeople also ask\nHow much sleep');
    expect(text).toContain('Most teens need about 8 to 10 hours of sleep each night.');
  });

  it("leaves the text whole when it can't tell where the overview ends", () => {
    const unended = 'Search Results\nAI Overview\nA teenager needs 8 to 10 hours.\nSources';
    expect(textWithoutAiOverview(unended)).toBe(unended);
  });

  it('leaves a page with no overview whole', () => {
    const plain = 'Search Results\nWeb results\nEasy Pasta Recipes';
    expect(textWithoutAiOverview(plain)).toBe(plain);
  });

  it('only takes a line that is just the heading for the overview', () => {
    const mention = 'Web results\nWhat is an AI Overview, and is it right?\nPeople also ask';
    expect(textWithoutAiOverview(mention)).toBe(mention);
  });
});

describe('outlineWithoutAiOverview', () => {
  it("drops the overview's heading and everything up to the next section", () => {
    const outline = outlineWithoutAiOverview(RESULTS_OUTLINE);
    expect(outline).toBe(
      [
        '- document "teen sleep - Google Search"',
        '  - heading "Search Results" [level=1] [ref=e34]',
        '  - main [ref=e35]',
        '    - text "[Google\'s AI Overview was here, left out.]"',
        '    - heading "Web results" [level=2] [ref=e44]',
        '    - link "How Much Sleep Do I Need? health.example" [ref=e45]',
        '      - heading "How Much Sleep Do I Need?" [level=3] [ref=e46]',
        '  - contentinfo [ref=e50]',
      ].join('\n')
    );
  });

  it('stops where the overview\'s container closes, when no section follows', () => {
    const outline = outlineWithoutAiOverview(
      [
        '  - main [ref=e35]',
        '    - heading "AI Overview" [level=2] [ref=e36]',
        '    - text "8 to 10 hours"',
        '  - contentinfo [ref=e50]',
      ].join('\n')
    );
    expect(outline).toBe(
      [
        '  - main [ref=e35]',
        '    - text "[Google\'s AI Overview was here, left out.]"',
        '  - contentinfo [ref=e50]',
      ].join('\n')
    );
  });

  it('drops an overview that comes after the first result', () => {
    const outline = outlineWithoutAiOverview(
      [
        '    - heading "Web results" [level=2] [ref=e36]',
        '    - link "Easy Pasta Recipes" [ref=e37]',
        '    - heading "AI Overview" [level=2] [ref=e41]',
        '    - heading "Quick & Pantry-Friendly" [level=3] [ref=e45]',
        '    - heading "Web results" [level=2] [ref=e52]',
        '    - link "Weeknight Pasta" [ref=e53]',
      ].join('\n')
    );
    expect(outline).not.toMatch(/Pantry-Friendly/);
    expect(outline).toMatch(/Easy Pasta Recipes[\s\S]*left out[\s\S]*Weeknight Pasta/);
  });

  it('leaves an outline with no overview whole', () => {
    const plain = '- main [ref=e1]\n  - heading "Web results" [level=2] [ref=e2]';
    expect(outlineWithoutAiOverview(plain)).toBe(plain);
  });
});
