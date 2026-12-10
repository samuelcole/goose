// Whether a site in the web pane looks signed in, judged from its cookies in
// the pane's own partition, so what's learned there can be flagged before
// the user exports a map (agentMaps.ts). It's a heuristic: a cookie counts
// only when it's named like a session or sign-in and a page script can't
// read it (HttpOnly) or it's sent only over HTTPS. No Electron import, so
// tests can run it directly.

export interface CookieFacts {
  name: string;
  httpOnly: boolean;
  secure: boolean;
}

const SESSION_NAME = /sess|sid|auth|token|login|logged|jwt|remember|account|user_?id/i;

export function likelySessionCookie(cookie: CookieFacts): boolean {
  return SESSION_NAME.test(cookie.name) && (cookie.httpOnly || cookie.secure);
}

export function looksSignedIn(cookies: readonly CookieFacts[]): boolean {
  return cookies.some(likelySessionCookie);
}
