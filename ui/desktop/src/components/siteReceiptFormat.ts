import type { SiteReceipt } from '../acp/siteReceipts';

export function siteHost(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

function formatValue(value: unknown): string {
  return typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
}

/** Each thing a site received as `name = value`, in the order it was sent. */
export function receivedFields(receipt: SiteReceipt): string[] {
  return Object.entries(receipt.received).map(([name, value]) => `${name} = ${formatValue(value)}`);
}

export function visitedUrl(receipt: SiteReceipt): string | null {
  return receipt.kind === 'visit' && typeof receipt.received.url === 'string'
    ? receipt.received.url
    : null;
}
