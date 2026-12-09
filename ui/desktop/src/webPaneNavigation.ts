export const MAX_NAVIGATION_CHARS = 8000;

// The text of a page's navigation landmarks, run in the pane's isolated
// world. Navigation inside the page's header or banner is left out: a
// signed-in site greets the user there by name, and this text decides which
// of the user's words count as the site's own (acp/agentMaps.ts).
export const NAVIGATION_SCRIPT = `(() => {
  const parts = [];
  let length = 0;
  for (const el of document.querySelectorAll('nav, [role="navigation"]')) {
    if (el.closest('header, [role="banner"]')) continue;
    const text = (el.innerText || '').replace(/\\s+/g, ' ').trim();
    if (!text) continue;
    parts.push(text);
    length += text.length;
    if (length > ${MAX_NAVIGATION_CHARS}) break;
  }
  return { url: location.href, text: parts.join('\\n') };
})()`;
