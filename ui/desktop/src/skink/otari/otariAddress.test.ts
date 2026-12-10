import { describe, expect, it } from 'vitest';
import { otariEndpoints, otariOperator, parseOtariAddress } from './otariAddress';

describe('parseOtariAddress', () => {
  it.each([
    ['http://localhost:8000', 'http://localhost:8000', null],
    ['http://localhost:8000/', 'http://localhost:8000', null],
    ['http://127.0.0.1:8000/api/v1', 'http://127.0.0.1:8000', '/api/v1'],
    ['http://[::1]:8000/api/v1/', 'http://[::1]:8000', '/api/v1'],
    ['https://otari.example.org/v1', 'https://otari.example.org', '/v1'],
    ['https://otari.example.org', 'https://otari.example.org', null],
    ['  https://Otari.Example.org/  ', 'https://otari.example.org', null],
  ])('accepts %s', (input, origin, prefix) => {
    expect(parseOtariAddress(input)).toEqual({ ok: true, origin, prefix });
  });

  it.each([
    ['localhost:8000', 'http://localhost:8000'],
    ['otari.example.org', 'https://otari.example.org'],
  ])('fills in a missing scheme for %s', (input, origin) => {
    expect(parseOtariAddress(input)).toEqual({ ok: true, origin, prefix: null });
  });

  it('refuses plain HTTP to anything but loopback', () => {
    expect(parseOtariAddress('http://otari.example.org')).toEqual({
      ok: false,
      reason: 'insecure',
    });
    expect(parseOtariAddress('http://192.168.1.5:8000')).toEqual({ ok: false, reason: 'insecure' });
    expect(parseOtariAddress('http://localhost.example.org')).toEqual({
      ok: false,
      reason: 'insecure',
    });
  });

  it.each([
    'https://user:pw@otari.example.org',
    'https://otari.example.org/?x=1',
    'https://otari.example.org/#frag',
    'https://otari.example.org/dashboard',
    'https://otari.example.org/api/v1/chat/completions',
    'ftp://otari.example.org',
    '',
    'not a url at all',
  ])('refuses %s', (input) => {
    expect(parseOtariAddress(input).ok).toBe(false);
  });
});

describe('otariEndpoints', () => {
  it('puts every endpoint under the API prefix', () => {
    expect(otariEndpoints('http://localhost:8000', '/api/v1')).toEqual({
      api: 'http://localhost:8000/api/v1',
      models: 'http://localhost:8000/api/v1/models',
      chatCompletions: 'http://localhost:8000/api/v1/chat/completions',
      authorize: 'http://localhost:8000/api/v1/oauth/apps/authorize',
      token: 'http://localhost:8000/api/v1/oauth/apps/token',
      revoke: 'http://localhost:8000/api/v1/oauth/apps/revoke',
    });
    expect(otariEndpoints('https://otari.example.org', '/v1').chatCompletions).toBe(
      'https://otari.example.org/v1/chat/completions'
    );
  });
});

describe('otariOperator', () => {
  it('calls only a loopback server local', () => {
    expect(otariOperator('http://localhost:8000')).toEqual({ kind: 'local' });
    expect(otariOperator('http://127.0.0.1:8000')).toEqual({ kind: 'local' });
    expect(otariOperator('http://[::1]:8000')).toEqual({ kind: 'local' });
  });

  it('names the host of any other server as its operator', () => {
    expect(otariOperator('https://otari.example.org')).toEqual({
      kind: 'remote',
      host: 'otari.example.org',
    });
    expect(otariOperator('https://localhost.example.org')).toEqual({
      kind: 'remote',
      host: 'localhost.example.org',
    });
  });
});
