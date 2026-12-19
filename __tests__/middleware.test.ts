import { describe, it, expect } from 'vitest';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { middleware } from '@/middleware';

function apiRequestWithToken(token: string): NextRequest {
  return new NextRequest('http://localhost/api/basars', { headers: { cookie: `token=${token}` } });
}

describe('middleware – Algorithmus des Tokens', () => {
  it('lässt ein HS256-Token mit dem Geheimnis aus env.ts durch', async () => {
    const res = await middleware(apiRequestWithToken(jwt.sign({ role: 'seller', sellerId: 1234 }, process.env.JWT_SECRET!)));
    expect(res.status).toBe(200);
  });

  it('lehnt ein HS512-Token mit demselben Geheimnis mit 401 ab', async () => {
    const res = await middleware(apiRequestWithToken(jwt.sign({ role: 'seller', sellerId: 1234 }, process.env.JWT_SECRET!, { algorithm: 'HS512' })));
    expect(res.status).toBe(401);
  });
});
