export interface JwtPayload {
  channel: string;
  role: string;
  exp: number;
  [key: string]: unknown;
}

export interface AuthInfo {
  jwt: string;        // cleaned token, ready to use as Bearer value
  channelId: string;
  role: string;
  exp: number;        // Unix timestamp, 0 if not present in payload
}

export function cleanToken(raw: string): string {
  if (!raw) return '';
  let s = String(raw);
  s = s.replace(/^\s*Bearer\s+/i, '');
  s = s.replace(/^["']|["']$/g, '');
  s = s.replace(/[^A-Za-z0-9._-]/g, '');
  return s;
}

export function decodeJwt(jwt: string): JwtPayload | null {
  try {
    const parts = jwt.split('.');
    if (parts.length < 2) return null;
    let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    return JSON.parse(atob(b64)) as JwtPayload;
  } catch {
    return null;
  }
}

export function validateJwt(raw: string): AuthInfo {
  const jwt = cleanToken(raw);
  if (!jwt.startsWith('eyJ')) throw new Error('Invalid JWT: must start with eyJ');
  const payload = decodeJwt(jwt);
  if (!payload) throw new Error('Invalid JWT: could not decode payload');
  if (!payload.channel) throw new Error('Invalid JWT: missing channel claim');
  const now = Math.floor(Date.now() / 1000);
  if (payload.exp && payload.exp < now) throw new Error('JWT is expired');
  return {
    jwt,
    channelId: payload.channel,
    role: payload.role || '',
    exp: payload.exp || 0,
  };
}
