export type OtariApiPrefix = '/api/v1' | '/v1';
export type ParsedOtariAddress =
  | { ok: true; origin: string; prefix: OtariApiPrefix | null }
  | { ok: false; reason: 'invalid' | 'insecure' };
export interface OtariEndpoints {
  api: string;
  models: string;
  chatCompletions: string;
  authorize: string;
  token: string;
}
export type OtariOperator = { kind: 'local' } | { kind: 'remote'; host: string };
export function parseOtariAddress(_input: string): ParsedOtariAddress {
  return { ok: false, reason: 'invalid' };
}
export function otariEndpoints(_origin: string, _prefix: OtariApiPrefix): OtariEndpoints {
  return { api: '', models: '', chatCompletions: '', authorize: '', token: '' };
}
export function otariOperator(_origin: string): OtariOperator {
  return { kind: 'local' };
}
