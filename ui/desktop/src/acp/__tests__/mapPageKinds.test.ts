import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUserMessage } from '../../types/message';
import { installFakeMapMemory } from './fakeMapMemory';

const GITHUB = 'https://github.com';
const BOOKS = 'https://www.gutenberg.org';
const electron = () => (window as unknown as { electron: Record<string, unknown> }).electron;

async function load(signedIn: boolean) {
  vi.resetModules();
  electron().webPane = { signedIn: vi.fn(async () => signedIn) };
  const maps = await import('../agentMaps');
  const induction = await import('../mapInduction');
  await maps.loadMaps();
  return { maps, induction };
}

// What exploring one's own GitHub issues and pull requests opened (SKK-109).
const GITHUB_VISITS: Array<[string, string]> = [
  ['/', 'GitHub'],
  ['/pulls', 'Pull requests'],
  ['/notifications', 'Notifications'],
  [
    '/mozilla-ai/any-llm/issues/123',
    '[BUG] Ollama: each streamed chunk gets a new id · Issue #123 · mozilla-ai/any-llm',
  ],
  [
    '/mozilla-ai/aaf/pull/12',
    'Fix CLI planner handoff and honor action review before submission by someone · Pull Request #12 · mozilla-ai/aaf',
  ],
  [
    '/vercel/vercel/pull/15012',
    '[node] Update undici to 6.29.0 by someone · Pull Request #15012 · vercel/vercel',
  ],
  ['/OpenVTC/openvtc', 'GitHub - OpenVTC/openvtc: Open Verifiable Trust Community (OVTC) · GitHub'],
];

function explore(
  induction: Awaited<ReturnType<typeof load>>['induction'],
  visits: Array<[string, string]>
) {
  induction.startMapTurn('s1', createUserMessage('show me my open issues and pull requests'));
  for (const [path, title] of visits) induction.traceOpen('s1', `${GITHUB}${path}`, title, 200);
}

describe('learning what kinds of page a site has, rather than which pages were visited', () => {
  beforeEach(() => {
    localStorage.clear();
    installFakeMapMemory();
  });
  afterEach(() => {
    delete electron().webPane;
  });

  it('learns a signed-in site as kinds of page, with none of the pages own titles or names', async () => {
    const { maps, induction } = await load(true);
    maps.noteSiteNavigation(GITHUB, 'Pull requests Issues Notifications');
    explore(induction, GITHUB_VISITS);
    await induction.learnMapsAfterTurn('s1');
    const map = maps.mapFor(GITHUB)!;
    const sections = map.sections.map((s) => [s.url ?? s.urlPattern, s.title]);
    expect(sections).toEqual(
      expect.arrayContaining([
        ['/pulls', 'Pull requests'],
        ['/notifications', 'Notifications'],
        ['/{name}/{name}/issues/{n}', 'Issues › {n}'],
        ['/{name}/{name}/pull/{n}', 'Pull › {n}'],
        ['/{name}/{name}', expect.not.stringMatching(/OpenVTC|Verifiable/)],
      ])
    );
    // Two pull requests are one kind of page.
    expect(map.sections.filter((s) => s.urlPattern === '/{name}/{name}/pull/{n}')).toHaveLength(1);
    expect(JSON.stringify(map)).not.toMatch(
      /Ollama|planner|undici|OpenVTC|openvtc|Verifiable|mozilla-ai|any-llm|vercel\/vercel|#12|aaf/
    );
  });

  it('counts a second visit to another issue as the same page, and the same steps as the same workflow', async () => {
    const { maps, induction } = await load(true);
    maps.noteSiteNavigation(GITHUB, 'Pull requests Issues Notifications');
    explore(induction, [
      ['/pulls', 'Pull requests'],
      ['/mozilla-ai/any-llm/issues/123', 'One bug · Issue #123 · mozilla-ai/any-llm'],
    ]);
    induction.traceAction('s1', GITHUB, { do: 'click', role: 'link', name: 'Pull requests' });
    await induction.learnMapsAfterTurn('s1');
    explore(induction, [
      ['/pulls', 'Pull requests'],
      ['/samuelcole/notes/issues/7', 'Another bug · Issue #7 · samuelcole/notes'],
    ]);
    induction.traceAction('s1', GITHUB, { do: 'click', role: 'link', name: 'Pull requests' });
    const learned = await induction.learnMapsAfterTurn('s1');
    const map = maps.mapFor(GITHUB)!;
    expect(map.sections.filter((s) => s.urlPattern === '/{name}/{name}/issues/{n}')).toHaveLength(
      1
    );
    expect(map.workflows).toHaveLength(1);
    expect(map.workflows[0]['x-skink']?.runs).toBe(2);
    expect(learned[0]?.repeated).toEqual([map.workflows[0].id]);
    expect(JSON.stringify(map)).not.toMatch(/samuelcole|notes|bug/i);
  });

  it("names a public site's numbered pages by their kind too", async () => {
    const { maps, induction } = await load(false);
    induction.startMapTurn('s1', createUserMessage('find frankenstein'));
    induction.traceOpen('s1', `${BOOKS}/ebooks/84`, 'Frankenstein | Project Gutenberg', 200);
    induction.traceOpen('s1', `${BOOKS}/ebooks/345`, 'Dracula | Project Gutenberg', 200);
    await induction.learnMapsAfterTurn('s1');
    expect(maps.mapFor(BOOKS)!.sections.map((s) => [s.urlPattern, s.title])).toEqual([
      ['/ebooks/{n}', 'Ebooks › {n}'],
    ]);
  });

  it('cleans up maps learned page by page before, when maps load', async () => {
    vi.resetModules();
    const fake = installFakeMapMemory();
    const learned = (at: number, signedIn = true) => ({ source: 'learned', at, signedIn });
    fake.maps.set(GITHUB, {
      version: 1,
      sections: [
        { id: 'pulls', title: 'Pull requests', url: '/pulls', 'x-skink': learned(1) },
        {
          id: 'mozilla-ai-any-llm-issues-id',
          title:
            '[BUG] Ollama: each streamed chunk gets a new id · Issue #{id} · mozilla-ai/any-llm',
          urlPattern: '/mozilla-ai/any-llm/issues/{id}',
          'x-skink': learned(2),
        },
        {
          id: 'mozilla-ai-aaf-pull-12',
          title: 'Fix CLI planner handoff · Pull Request #12 · mozilla-ai/aaf',
          url: '/mozilla-ai/aaf/pull/12',
          'x-skink': learned(3),
        },
        {
          id: 'saved-by-hand',
          title: 'My own note',
          url: '/mozilla-ai/aaf/pull/12',
          'x-skink': { ...learned(4), edited: true },
        },
      ],
      workflows: [
        {
          id: 'learned-abc',
          title: 'Reach Fix CLI planner handoff · Pull Request #12 · mozilla-ai/aaf',
          steps: [
            { section: 'pulls', 'x-skink': { action: { do: 'open', url: '/pulls' } } },
            {
              section: 'mozilla-ai-aaf-pull-12',
              'x-skink': { action: { do: 'open', url: '/mozilla-ai/aaf/pull/12' } },
            },
          ],
          'x-skink': learned(5),
        },
      ],
    });
    const maps = await import('../agentMaps');
    await maps.loadMaps();
    const map = maps.mapFor(GITHUB)!;
    const kept = map.sections.filter((s) => !s['x-skink']?.edited);
    expect(kept.map((s) => [s.url ?? s.urlPattern, s.title])).toEqual([
      ['/pulls', 'Pull requests'],
      ['/{name}/{name}/issues/{n}', 'Issues › {n}'],
      ['/{name}/{name}/pull/{n}', 'Pull › {n}'],
    ]);
    // What the user edited is theirs, and stays as they left it.
    expect(map.sections.find((s) => s['x-skink']?.edited)?.title).toBe('My own note');
    const steps = map.workflows[0].steps;
    expect(steps.map((s) => s['x-skink']?.action)).toEqual([
      { do: 'open', url: '/pulls' },
      { do: 'open', url: '/{name}/{name}/pull/{n}' },
    ]);
    expect(steps[1].section).toBe(kept[2].id);
    expect(map.workflows[0].title).toBe('Reach Pull › {n}');
    expect(fake.memory.putMap).toHaveBeenCalledWith(
      expect.anything(),
      GITHUB,
      expect.anything(),
      'app_learned'
    );
  });
});

describe('telling a numbered part of an address from an ordinary word', () => {
  it('keeps words with a digit or two, and hex-looking letters, as they are', async () => {
    const { pageKind } = await import('../pageKinds');
    const kind = (path: string) =>
      pageKind('https://tv.example', path, 'A page', { signedIn: false, siteWords: () => false })
        .path;
    expect(kind('/season2/episode10')).toBe('/season2/episode10');
    expect(kind('/orders2/list')).toBe('/orders2/list');
    expect(kind('/cafefacefeed/page')).toBe('/cafefacefeed/page');
    expect(kind('/watch/8812')).toBe('/watch/{n}');
    expect(kind('/v/3f9a2c4e1b7d')).toBe('/v/{n}');
    expect(kind('/item/ab12cd34ef')).toBe('/item/{n}');
    expect(kind('/menu/Caf%C3%A9_cr%C3%A8me')).toBe('/menu/Caf%C3%A9_cr%C3%A8me');
  });
});

describe("telling a page's subject in its address from a section of the site", () => {
  const kind = async (path: string, title: string) => {
    const { pageKind } = await import('../pageKinds');
    return pageKind('https://en.wikipedia.org', path, title, {
      signedIn: false,
      siteWords: () => false,
    });
  };

  it('makes the part of an address that the title names as its subject a {name}', async () => {
    expect(await kind('/wiki/Firefox', 'Firefox - Wikipedia')).toEqual({
      path: '/wiki/{name}',
      pattern: true,
      title: 'Wiki › {name}',
    });
    expect((await kind('/wiki/Tim_Berners-Lee', 'Tim Berners-Lee - Wikipedia')).path).toBe(
      '/wiki/{name}'
    );
    expect((await kind('/wiki/Caf%C3%A9', 'Café – Wikipedia')).path).toBe('/wiki/{name}');
  });

  it('names the subject even when the site links to it, as Wikipedia links to every article', async () => {
    const { pageKind } = await import('../pageKinds');
    expect(
      pageKind(
        'https://en.wikipedia.org',
        '/wiki/Margaret_Hamilton_(software_engineer)',
        'Margaret Hamilton (software engineer) - Wikipedia',
        { signedIn: false, siteWords: () => true }
      ).path
    ).toBe('/wiki/{name}');
  });

  it("keeps a section whose title is only the section's own name, and pages with no subject in their title", async () => {
    expect((await kind('/news', 'News | The Site')).path).toBe('/news');
    expect((await kind('/', 'Wikipedia')).path).toBe('/');
    expect((await kind('/wiki/Firefox', 'Wikipedia, the free encyclopedia')).path).toBe(
      '/wiki/Firefox'
    );
  });

  it('learns two articles read in turn as one kind of page, so the second is a repeat', async () => {
    const { maps, induction } = await load(false);
    const ids = [];
    for (const [slug, title] of [
      ['Firefox', 'Firefox - Wikipedia'],
      ['Mozilla_Foundation', 'Mozilla Foundation - Wikipedia'],
    ]) {
      induction.startMapTurn('s1', createUserMessage('summarize it'));
      induction.traceOpen('s1', `https://en.wikipedia.org/wiki/${slug}`, title, 200);
      induction.traceRead('s1', `https://en.wikipedia.org/wiki/${slug}`, title);
      ids.push(await induction.learnMapsAfterTurn('s1'));
    }
    expect(ids[1][0].repeated).toHaveLength(1);
    expect(maps.mapFor('https://en.wikipedia.org')!.sections.map((s) => s.urlPattern)).toEqual([
      '/wiki/{name}',
    ]);
  });
});

describe('merging pages of one kind when maps load', () => {
  it("keeps what either entry said, and merges an entry already stored as the kind's pattern", async () => {
    vi.resetModules();
    const fake = installFakeMapMemory();
    const learned = { source: 'learned', at: 1, signedIn: true };
    fake.maps.set(GITHUB, {
      version: 1,
      sections: [
        {
          id: 'already-pattern',
          title: 'An issue',
          urlPattern: '/{name}/{name}/issues/{n}',
          'x-skink': learned,
        },
        {
          id: 'octocat-repo-a-issues-1',
          title: 'Bug one · Issue #1 · octocat/repo-a',
          url: '/octocat/repo-a/issues/1',
          summary: 'Comments are at the bottom.',
          tools: ['add_comment'],
          'x-skink': learned,
        },
      ],
      workflows: [],
    });
    const maps = await import('../agentMaps');
    await maps.loadMaps();
    const issues = maps
      .mapFor(GITHUB)!
      .sections.filter((s) => s.urlPattern === '/{name}/{name}/issues/{n}');
    expect(issues).toHaveLength(1);
    expect(issues[0].summary).toBe('Comments are at the bottom.');
    expect(issues[0].tools).toEqual(['add_comment']);
  });
});
