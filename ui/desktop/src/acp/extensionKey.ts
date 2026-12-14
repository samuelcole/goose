// goose replaces an extension by key, so re-adding "pages" or a site's server
// always wins over whatever a forked or reloaded session inherited.
export function extensionKeyFor(name: string): string {
  let result = '';
  for (const char of name) {
    if (/[A-Za-z0-9_-]/.test(char)) result += char;
    else if (!/\s/.test(char)) result += '_';
  }
  return result.toLowerCase();
}

// goose names a site server's tools by its extension key, so a host's dots
// and port colon arrive as underscores: `site_127_0_0_1_8771__search`.
export function siteServerToolPrefix(host: string): string {
  return `${extensionKeyFor(`site_${host}`)}__`;
}
