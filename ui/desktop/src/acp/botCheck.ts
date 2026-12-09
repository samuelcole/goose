// A page that stands between the agent and a site until a person proves
// they're one: a CAPTCHA, or a "verifying your browser" interstitial. The
// agent can't pass it and mustn't try, but the user, looking at the same pane,
// can. Telling them apart only needs the address and title; a page faking one
// gains nothing but a request that the user look at it.
// Anchored at the start, so an article about CAPTCHAs isn't taken for one.
const TITLES = [
  /^just a moment/i,
  /^one more step/i,
  /^attention required/i,
  /^pardon our interruption/i,
  /^verify(ing)? (that )?(you are|you're) (a )?human/i,
  /^verify(ing)? your browser/i,
  /^checking (your browser|if the site connection is secure)/i,
  /^are you a (robot|human)/i,
  /^(human verification|security check|bot check|captcha|recaptcha)\b/i,
  /^ddos-guard/i,
];

const PATHS = [/\/(challenge|captcha)(\/|$)/i, /\/cdn-cgi\/challenge-platform\//i, /^\/sorry\//i];

export function isBotCheck(url: string, title: string): boolean {
  if (TITLES.some((t) => t.test(title.trim()))) return true;
  try {
    const parsed = new URL(url);
    return PATHS.some((p) => p.test(parsed.pathname)) || parsed.searchParams.has('__cf_chl_rt_tk');
  } catch {
    return false;
  }
}

export const BOT_CHECK_NOTE =
  "This page is a bot check: the site wants a person to prove they're one before it shows the page. You can't pass it and mustn't try, but the user can: it's in the pane beside the chat. Tell them, ask them to solve it, and end your turn. When they say it's done, read the pane again. Don't go around it some other way, such as fetching the address from a shell.";
