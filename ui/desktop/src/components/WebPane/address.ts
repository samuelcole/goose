// A scheme followed by anything but a port number: "mailto:", "javascript:",
// but not "localhost:3000".
const OTHER_SCHEME = /^[a-z][a-z0-9+.-]*:(?!\d)/i;

/**
 * The web page an address typed by the user names, or null when it names
 * none. An address without a scheme is taken as https. Only http and https
 * pages open in the web pane, and words that aren't an address go nowhere:
 * there's no search engine to send them to.
 */
export function addressToUrl(input: string): string | null {
  const address = input.trim();
  if (!address || /\s/.test(address)) return null;
  const hasWebScheme = /^https?:\/\//i.test(address);
  if (!hasWebScheme && OTHER_SCHEME.test(address)) return null;
  let url: URL;
  try {
    url = new URL(hasWebScheme ? address : `https://${address}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!hasWebScheme && !url.hostname.includes('.') && url.hostname !== 'localhost') return null;
  return url.href;
}
