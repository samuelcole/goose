import { describe, expect, it } from 'vitest';
import { looksSignedIn, likelySessionCookie } from './webPaneSignedIn';

const cookie = (name: string, flags: { httpOnly?: boolean; secure?: boolean } = {}) => ({
  name,
  httpOnly: flags.httpOnly ?? false,
  secure: flags.secure ?? false,
});

describe('telling whether a site in the pane looks signed in, from its cookies', () => {
  it('counts a protected cookie named like a session or sign-in', () => {
    for (const name of [
      '_gh_sess',
      'sessionid',
      'connect.sid',
      'auth_token',
      'SSID',
      'remember_user_token',
      'jwt',
      'logged_in',
    ]) {
      expect(likelySessionCookie(cookie(name, { httpOnly: true })), name).toBe(true);
    }
    expect(likelySessionCookie(cookie('__Secure-next-auth.session-token', { secure: true }))).toBe(
      true
    );
  });

  it("doesn't count analytics or preference cookies, or a session-like name a page script can read and set", () => {
    for (const name of ['_ga', '_gid', 'theme', 'lang', 'cookie_consent']) {
      expect(likelySessionCookie(cookie(name, { httpOnly: true, secure: true })), name).toBe(false);
    }
    expect(likelySessionCookie(cookie('sessionid'))).toBe(false);
  });

  it('looks signed in when any cookie does', () => {
    expect(looksSignedIn([cookie('_ga'), cookie('sessionid', { httpOnly: true })])).toBe(true);
    expect(looksSignedIn([cookie('_ga'), cookie('theme')])).toBe(false);
    expect(looksSignedIn([])).toBe(false);
  });
});
