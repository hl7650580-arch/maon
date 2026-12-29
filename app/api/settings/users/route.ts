import { NextRequest, NextResponse } from 'next/server';
import sql from '@/lib/db';
import bcrypt from 'bcryptjs';
import { MAX_FIELD_LENGTH, passwordError } from '@/lib/password';

export async function GET() {
  const users = await sql`SELECT id, username, created_at FROM users ORDER BY id`;
  return NextResponse.json(users);
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const username: unknown = body?.username;
  const password: unknown = body?.password;
  if (typeof username !== 'string' || !username.trim() || username.length > MAX_FIELD_LENGTH) {
    return NextResponse.json({ error: 'שם המשתמש חסר או ארוך מדי' }, { status: 400 });
  }
  const invalid = passwordError(password);
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });
  const hash = await bcrypt.hash(password as string, 10);
  try {
    await sql`INSERT INTO users (username, password_hash) VALUES (${username}, ${hash})`;
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: 'שם משתמש כבר קיים' }, { status: 409 });
  }
}
