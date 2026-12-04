import type { OtariApiPrefix, OtariEndpoints } from './otariAddress';
export type OtariDetection = { status: 'found'; prefix: OtariApiPrefix } | { status: 'unreachable' | 'not-otari' };
export async function detectOtari(_origin: string, _prefix: OtariApiPrefix | null): Promise<OtariDetection> {
  return { status: 'unreachable' };
}
export async function listOtariModels(_api: string, _key: string): Promise<{ ok: true; models: string[] } | { ok: false; reason: 'unauthorized' | 'error' }> {
  return { ok: false, reason: 'error' };
}
export async function probeOtariToolCalling(_api: string, _key: string, _model: string): Promise<'supported' | 'unsupported' | 'unauthorized' | 'error'> {
  return 'error';
}
export interface OtariOAuthOptions {
  endpoints: OtariEndpoints;
  clientId: string;
  timeoutMs: number;
  openUrl: (url: string) => Promise<void>;
  signal?: AbortSignal;
}
export async function runOtariOAuth(_o: OtariOAuthOptions): Promise<{ ok: true; key: string } | { ok: false; reason: string }> {
  return { ok: false, reason: 'token' };
}
