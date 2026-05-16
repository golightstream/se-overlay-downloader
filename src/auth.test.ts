import { describe, test, expect } from 'bun:test';
import { cleanToken, decodeJwt, validateJwt } from './auth.js';

// Build a valid non-expired test JWT manually
// Header: {"alg":"HS256"} → eyJhbGciOiJIUzI1NiJ9
// Payload: {"channel":"12345","role":"owner","exp":9999999999}
const PAYLOAD_B64 = btoa(JSON.stringify({ channel: '12345', role: 'owner', exp: 9999999999 }))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
const TEST_JWT = `eyJhbGciOiJIUzI1NiJ9.${PAYLOAD_B64}.fakesig`;

describe('cleanToken', () => {
  test('strips Bearer prefix', () => {
    expect(cleanToken(`Bearer ${TEST_JWT}`)).toBe(TEST_JWT);
  });
  test('strips surrounding quotes', () => {
    expect(cleanToken(`"${TEST_JWT}"`)).toBe(TEST_JWT);
  });
  test('strips whitespace and non-JWT chars', () => {
    expect(cleanToken(`  ${TEST_JWT}  `)).toBe(TEST_JWT);
  });
  test('returns empty string for empty input', () => {
    expect(cleanToken('')).toBe('');
  });
});

describe('decodeJwt', () => {
  test('decodes valid JWT and returns payload', () => {
    const payload = decodeJwt(TEST_JWT);
    expect(payload?.channel).toBe('12345');
    expect(payload?.role).toBe('owner');
    expect(payload?.exp).toBe(9999999999);
  });
  test('returns null for token with fewer than 2 segments', () => {
    expect(decodeJwt('onlyone')).toBeNull();
  });
  test('returns null when payload is not valid JSON', () => {
    expect(decodeJwt('eyJ.!!!.sig')).toBeNull();
  });
});

describe('validateJwt', () => {
  test('returns AuthInfo for a valid JWT', () => {
    const info = validateJwt(TEST_JWT);
    expect(info.channelId).toBe('12345');
    expect(info.role).toBe('owner');
    expect(info.jwt).toBe(TEST_JWT);
  });
  test('strips Bearer prefix before validating', () => {
    const info = validateJwt(`Bearer ${TEST_JWT}`);
    expect(info.channelId).toBe('12345');
  });
  test('throws for an expired JWT', () => {
    const expiredB64 = btoa(JSON.stringify({ channel: '12345', role: 'owner', exp: 1 }))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
    const expiredJwt = `eyJhbGciOiJIUzI1NiJ9.${expiredB64}.sig`;
    expect(() => validateJwt(expiredJwt)).toThrow('expired');
  });
  test('throws when channel claim is missing', () => {
    const noChannelB64 = btoa(JSON.stringify({ role: 'owner', exp: 9999999999 }))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
    const noChannelJwt = `eyJhbGciOiJIUzI1NiJ9.${noChannelB64}.sig`;
    expect(() => validateJwt(noChannelJwt)).toThrow('channel');
  });
  test('throws for an empty string', () => {
    expect(() => validateJwt('')).toThrow();
  });
});
