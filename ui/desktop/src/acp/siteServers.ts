/** The site server each chat has attached in this run, by session. */
export const siteServers = new Map<
  string,
  { origin: string; key: string; url: string; tools: string[] | null }
>();
