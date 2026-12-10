// A learned map should say what kinds of page a site has ("an issue", at
// /{name}/{name}/issues/{n}), not which pages the user happened to open. A
// page's address and title name its subject: an issue's title, a repository,
// a book. Kept, they make the map a list of places the user went, and on a
// signed-in site they're the user's own work.
//
// So a numbered or id-like part of an address always becomes {n}. On a site
// that looks signed in, a part also becomes {name} unless the site publishes
// it as one of its own words, or it's a plain lowercase word that the page's
// title doesn't use as part of a name such as "owner/repo". A page whose
// address became a pattern is named by its kind ("Issues › {n}"), never its
// own title. A part that spells out the subject the title names, as an
// article's name under /wiki does, becomes {name} on any site. This is a heuristic with no model call: a signed-in user's own
// name in an address, written as a plain lowercase word with nothing beside
// it in the title, gets through (entries learned while signed in are flagged
// for export review, agentMaps.ts exportReview).
// No import of agentMaps, which uses this when maps load.

export interface PageKind {
  path: string;
  pattern: boolean;
  title: string;
}

interface KindOptions {
  signedIn: boolean;
  /** Whether the site itself publishes this text (agentMaps.ts inSiteVocabulary). */
  siteWords: (text: string) => boolean;
}

const PLAIN_WORD = /^[a-z]+$/;
const PLACEHOLDER = /^\{[\w -]+\}$/;

// An id rather than a word: all digits, four or more digits in a row, a long
// hex id, or a long mix with digits in two or more places, as in
// "ab12cd34ef". "season2", "orders2" and "episode10" are words.
function isNumbered(encoded: string): boolean {
  // "Caf%C3%A9" is a word: its escapes' digits aren't the address's.
  let segment = encoded;
  try {
    segment = decodeURIComponent(encoded);
  } catch {
    // Not encoded after all.
  }
  const digits = segment.replace(/\D/g, '').length;
  const digitRuns = segment.match(/\d+/g)?.length ?? 0;
  return (
    /^\d+$/.test(segment) ||
    /\d{4,}/.test(segment) ||
    (/^[0-9a-f]{12,}$/i.test(segment) && digits > 0) ||
    (segment.length >= 8 && digitRuns >= 2)
  );
}

// "Firefox - Wikipedia": the title's first part, before the site's name.
const TITLE_PARTS = /\s+[-–—|·:]\s+/;

function plainWords(text: string): string {
  let decoded = text;
  try {
    decoded = decodeURIComponent(text);
  } catch {
    // Not encoded after all; compare it as written.
  }
  return decoded
    .replace(/[-_+\s]+/g, ' ')
    .trim()
    .toLowerCase();
}

function titleSubject(title: string): string | undefined {
  const parts = title.split(TITLE_PARTS);
  return parts.length > 1 && parts[0].trim() ? plainWords(parts[0]) : undefined;
}

function humanize(segment: string): string {
  const words = segment.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function pageKind(
  origin: string,
  path: string,
  title: string,
  { signedIn, siteWords }: KindOptions
): PageKind {
  const raw = path.split('/');
  const lowerTitle = title.toLowerCase();
  const subject = titleSubject(title);
  // A part below the first that spells out what the title says the page is
  // about names one page of a kind, as an article's name does under /wiki.
  // The first part is the site's own section ("/news", "News | The Site").
  const namesSubject = (index: number) =>
    index >= 2 && subject !== undefined && plainWords(raw[index]) === subject;
  const namedInTitle = (index: number) =>
    [raw[index - 1], raw[index + 1]].some(
      (neighbour, side) =>
        !!neighbour &&
        lowerTitle.includes(
          (side === 0 ? `${neighbour}/${raw[index]}` : `${raw[index]}/${neighbour}`).toLowerCase()
        )
    );
  const segments = raw.map((segment, index) => {
    if (!segment) return segment;
    if (segment === '{id}' || isNumbered(segment)) return '{n}';
    if (PLACEHOLDER.test(segment)) return signedIn && segment === '{value}' ? '{name}' : segment;
    // Before the site's own words: a site like Wikipedia links to nearly
    // every article, so each article's name is one of its words.
    if (namesSubject(index)) return '{name}';
    if (!signedIn || siteWords(segment)) return segment;
    if (PLAIN_WORD.test(segment) && !namedInTitle(index)) return segment;
    return '{name}';
  });
  const kindPath = segments.join('/');
  const pattern = segments.some((segment) => PLACEHOLDER.test(segment));
  if (!pattern) return { path: kindPath, pattern, title };
  const literal = (segment: string) => !!segment && !PLACEHOLDER.test(segment);
  const last = segments.length - 1 - [...segments].reverse().findIndex(literal);
  const words = segments.filter(literal).map(humanize);
  const trailing = segments.slice(last + 1).find((segment) => PLACEHOLDER.test(segment));
  const host = new URL(origin).host.replace(/^www\./, '');
  return {
    path: kindPath,
    pattern,
    title:
      words.length === 0 ? `${host} page` : [...words, ...(trailing ? [trailing] : [])].join(' › '),
  };
}
