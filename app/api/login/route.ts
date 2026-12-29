import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import sql from '@/lib/db';
import { loginLimiter } from '@/lib/login-limit-store';
import { MAX_FIELD_LENGTH } from '@/lib/password';
import bcrypt from 'bcryptjs';

const isValidField = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_FIELD_LENGTH;

// ב-Vercel הכותרות האלה נקבעות על ידי הפלטפורמה, והגולש לא יכול לזייף אותן.
function clientIp(request: NextRequest): string {
  return request.headers.get('x-real-ip')
    ?? request.headers.get('x-forwarded-for')?.split(',')[0].trim()
    ?? 'unknown';
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const username: unknown = body?.username;
  const password: unknown = body?.password;
  if (!isValidField(username) || !isValidField(password)) {
    return NextResponse.json({ error: 'חסר שם משתמש או סיסמה' }, { status: 400 });
  }

  const ip = clientIp(request);
  const attempt = await loginLimiter.attempt(username, ip);
  if (!attempt.allowed) {
    const minutes = Math.ceil(attempt.retryAfterSec / 60);
    const wait = minutes === 1 ? 'דקה' : `${minutes} דקות`;
    return NextResponse.json(
      { error: `יותר מדי ניסיונות כניסה. אפשר לנסות שוב בעוד ${wait}` },
      { status: 429, headers: { 'Retry-After': String(attempt.retryAfterSec) } }
    );
  }

  // Try DB users first
  const rows = await sql`SELECT * FROM users WHERE username = ${username}` as { id: number; username: string; password_hash: string }[];

  if (rows.length > 0) {
    const valid = await bcrypt.compare(password, rows[0].password_hash);
    if (valid) {
      await loginLimiter.succeed(username, ip);
      const session = await getSession();
      session.isLoggedIn = true;
      session.username = username;
      await session.save();
      return NextResponse.json({ success: true });
    }
    return NextResponse.json({ error: 'שם משתמש או סיסמה שגויים' }, { status: 401 });
  }

  // Fallback to env vars (before DB migration)
  if (username === process.env.ADMIN_USER && password === process.env.ADMIN_PASSWORD) {
    await loginLimiter.succeed(username, ip);
    const session = await getSession();
    session.isLoggedIn = true;
    await session.save();
    return NextResponse.json({ success: true });
  }

  return NextResponse.json({ error: 'שם משתמש או סיסמה שגויים' }, { status: 401 });
}
