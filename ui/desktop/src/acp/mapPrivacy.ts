// What a map may keep about the user: nothing. Every map that reaches the
// store passes through here, whoever wrote it. Paths lose account numbers,
// emails and long ids, and so does any word with four or more digits in a
// name or title. Values the user typed are replaced wherever they appear,
// and words the user said are replaced where they land below a site's top
// level, as in /search/site/<term>. A top-level path such as
// /events is how the site works even if the user said "events", so it stays.
// So does a word the site publishes itself (acp/agentMaps.ts siteVocabulary),
// which the caller leaves out of the words the user said.
// A guide in prose gets the same text checks, and any address in it keeps
// only {placeholder} query values and loses its fragment.
// Over-generalizing only makes a map vaguer, so the checks lean that way.
import type { AgentMap } from './agentMaps';

export interface PersonalTerms {
  said: ReadonlySet<string>;
  typed: readonly string[];
}

export const NO_TERMS: PersonalTerms = { said: new Set(), typed: [] };

const STOPWORDS = new Set(
  'the and for are was were what when where which who how why with from this that these those have has had you your yours our ours their them they she him her his its into onto about there here then than can could would should will shall may might not but any all some one two get got let just like want need find show tell please does did done'.split(
    ' '
  )
);

export function wordsOf(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (w) => w.length >= 3 && !STOPWORDS.has(w)
  );
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function looksLikeId(segment: string): boolean {
  return (
    segment.includes('@') ||
    /\d{4,}/.test(segment) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(segment) ||
    /^[0-9a-f]{12,}$/i.test(segment) ||
    (segment.length >= 20 && /\d/.test(segment) && /[a-z]/i.test(segment) && !segment.includes('-'))
  );
}

const PLACEHOLDER_SEGMENT = /^(\{[\w -]+\}|:[\w]+|\*.*)$/;
// An address in prose: with a scheme, a bare host such as shop.example/path,
// or a path on its own.
const HOST = String.raw`(?:https?:\/\/[^\s/()<>"'?#]+|(?<![\p{L}\p{N}.@-])(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?=\/))`;
const ADDRESS_WITH_QUERY = new RegExp(
  String.raw`(${HOST}[^\s()<>"'?#]*|(?<![\p{L}\p{N}/])\/[^\s()<>"'?#]*)([?#][^\s()<>"']*)`,
  'gu'
);

const ADDRESS = new RegExp(
  String.raw`(${HOST})(\/[^\s()<>"'?#]*)|(?<![\p{L}\p{N}/:])(\/[^\s()<>"'?#]*)`,
  'gu'
);

function placeholderQueries(text: string): string {
  return text.replace(ADDRESS_WITH_QUERY, (_match, address: string, tail: string) => {
    const punctuation = tail.match(/[.,;:!]+$/)?.[0] ?? '';
    const [query] = tail.slice(0, tail.length - punctuation.length).split('#');
    if (!query.startsWith('?')) return address + punctuation;
    const params = query
      .slice(1)
      .split('&')
      .filter(Boolean)
      .map((param) => {
        const [key, ...value] = param.split('=');
        const kept = value.join('=');
        return /^\{[\w -]{1,40}\}$/.test(kept) ? `${key}=${kept}` : `${key}={value}`;
      });
    return `${address}${params.length > 0 ? `?${params.join('&')}` : ''}${punctuation}`;
  });
}

const EMAIL_DOMAIN = /[^\s/@]+\.[a-z]{2,}/iy;
const EMAIL_LOCAL_CHAR = /[^\s/@]/;

// The same matches as text.replace(/[^\s/@]+@[^\s/@]+\.[a-z]{2,}/gi, ...),
// found from each @ instead. That pattern retried from every character of a
// long run with no @ in it, which made it quadratic. Here each address's
// local part reaches back to where its run starts, or to where the previous
// address ended, as that pattern's leftmost match did.
function withoutEmails(text: string): string {
  let out = '';
  let from = 0;
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    if (at < from) continue;
    let start = at;
    while (start > from && EMAIL_LOCAL_CHAR.test(text[start - 1])) start--;
    if (start === at) continue;
    EMAIL_DOMAIN.lastIndex = at + 1;
    const domain = EMAIL_DOMAIN.exec(text);
    if (!domain) continue;
    out += `${text.slice(from, start)}{email}`;
    from = at + 1 + domain[0].length;
  }
  return out + text.slice(from);
}

/** Generalizes a map in place. Returns how many fields changed. */
const TITLE_PARTS = /(\s+[-–—|·•]\s+)/;
const PLACEHOLDER = /\{[\w -]+\}/g;

// A page title is often "<what's on the page> - <site>". When the leak check
// leaves a part with more placeholders than words, as in "{value} of the
// {value} - Wikipedia", that part says nothing, and the title becomes the
// site's part of it ("Wikipedia page").
function readableTitle(title: string, fallback: (site: string) => string): string {
  if (!title.includes('{')) return title;
  const parts = title.split(TITLE_PARTS).filter((_, i) => i % 2 === 0);
  const empty = (part: string) =>
    (part.match(PLACEHOLDER)?.length ?? 0) > wordsOf(part.replace(PLACEHOLDER, ' ')).length;
  if (!parts.some(empty)) return title;
  return fallback(
    parts
      .filter((part) => !empty(part))
      .map((part) => part.trim())
      .join(' · ')
  );
}

export function generalizeMap(map: AgentMap, terms: PersonalTerms): number {
  const ids = new Set<string>();
  const words = new Set<string>();
  const typed = terms.typed.filter((t) => t.trim().length >= 3).map((t) => t.trim());
  const typedSlugs = typed.map(slug);
  let changed = 0;

  const path = (value: string | undefined): string | undefined => {
    if (!value) return value;
    const segments = value.split('/');
    const next = segments.map((segment, index) => {
      if (!segment || PLACEHOLDER_SEGMENT.test(segment)) return segment;
      if (looksLikeId(segment)) {
        ids.add(segment);
        return '{id}';
      }
      const s = slug(segment);
      const typedHit = typedSlugs.findIndex((t) => s.includes(t));
      if (typedHit >= 0) return '{value}';
      if (index >= 2) {
        const hits = wordsOf(segment).filter((w) => terms.said.has(w));
        if (hits.length > 0) {
          hits.forEach((w) => words.add(w));
          return '{value}';
        }
      }
      return segment;
    });
    const result = next.join('/');
    if (result !== value) changed++;
    return result;
  };

  for (const section of map.sections) {
    if (section.url) {
      const url = path(section.url);
      if (url !== section.url) {
        delete section.url;
        section.urlPattern = url;
      }
    }
    if (section.urlPattern) section.urlPattern = path(section.urlPattern);
  }
  for (const workflow of map.workflows) {
    for (const step of workflow.steps) {
      const action = step['x-skink']?.action;
      if (action?.do === 'open') action.url = path(action.url)!;
    }
  }

  const guide = map['x-skink']?.guide;
  const proseOf = (g: NonNullable<typeof guide>) => [g, ...(g.topics ?? [])];
  for (const prose of guide ? proseOf(guide) : []) {
    prose.text = prose.text.replace(
      ADDRESS,
      (
        _match,
        host: string | undefined,
        hostPath: string | undefined,
        bare: string | undefined
      ) => {
        const raw = hostPath ?? bare ?? '';
        const punctuation = raw.match(/[.,;:!]+$/)?.[0] ?? '';
        return `${host ?? ''}${path(raw.slice(0, raw.length - punctuation.length))}${punctuation}`;
      }
    );
  }

  // One pattern for every id, longest first, so an id that contains another
  // is replaced whole and each field is scanned once rather than once per id.
  const idPattern =
    ids.size > 0
      ? new RegExp(
          [...ids]
            .sort((a, b) => b.length - a.length)
            .map(escapeRegExp)
            .join('|'),
          'gi'
        )
      : null;
  // An id-like word starts only where its run of letters and digits starts:
  // a match later in the run would also be found at its start, and a match
  // takes the whole run, so nothing changes, but a long run is scanned once
  // rather than again from every character.
  const replacements: Array<[RegExp, string]> = [
    ...(idPattern ? [[idPattern, '{id}'] as [RegExp, string]] : []),
    // Order, tracking and account numbers reach names and titles without
    // passing through a path, as in a link called "Order 88123".
    [/(?<![\p{L}\p{N}])[\p{L}\p{N}]*\d{4,}[\p{L}\p{N}]*/gu, '{id}'],
    ...typed.map((t): [RegExp, string] => [new RegExp(escapeRegExp(t), 'gi'), '{value}']),
    ...[...words].map((w): [RegExp, string] => [
      new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(w)}(?![\\p{L}\\p{N}])`, 'giu'),
      '{value}',
    ]),
  ];
  const text = <T extends string | undefined>(value: T): T => {
    if (!value) return value;
    const result = replacements.reduce(
      (s, [pattern, by]) => s.replace(pattern, by),
      withoutEmails(value as string)
    );
    if (result !== value) changed++;
    return result as T;
  };
  const idText = <T extends string | undefined>(value: T): T => {
    const result = text(value);
    return (result ? result.replace(/[{}]/g, '').toLowerCase() : result) as T;
  };

  for (const prose of guide ? proseOf(guide) : []) {
    const queries = placeholderQueries(prose.text);
    if (queries !== prose.text) changed++;
    prose.text = text(queries);
  }
  for (const topic of guide?.topics ?? []) {
    if (topic.title) topic.title = text(topic.title);
    if (topic.description) topic.description = text(placeholderQueries(topic.description));
  }
  if (map.site) {
    map.site.name = text(map.site.name);
    map.site.description = text(map.site.description);
  }
  const readable = (title: string, fallback: (site: string) => string): string => {
    const result = readableTitle(title, fallback);
    if (result !== title) changed++;
    return result;
  };
  for (const section of map.sections) {
    section.id = idText(section.id);
    section.title = readable(text(section.title), (site) =>
      site ? `${site} page` : (section.url ?? section.urlPattern ?? section.id)
    );
    section.summary = text(section.summary);
  }
  for (const workflow of map.workflows) {
    workflow.id = idText(workflow.id);
    workflow.title = readable(text(workflow.title), (site) =>
      site ? `Reach a ${site} page` : 'Steps that worked on this site'
    );
    for (const step of workflow.steps) {
      step.section = idText(step.section);
      step.hint = text(step.hint);
      const ext = step['x-skink'];
      if (!ext) continue;
      ext.expect = text(ext.expect);
      if (ext.action && ext.action.do !== 'open') {
        ext.action.name = text(ext.action.name);
        ext.action.under = text(ext.action.under);
      }
    }
  }
  return changed;
}
