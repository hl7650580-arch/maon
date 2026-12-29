import { NextRequest, NextResponse } from 'next/server';
import sql from '@/lib/db';
import bcrypt from 'bcryptjs';
import { getSession } from '@/lib/auth';
import { passwordError } from '@/lib/password';

export async function POST(request: NextRequest) {
  // המשתמש נלקח מהכניסה ולא מהטופס, כדי שאי אפשר יהיה לשנות סיסמה של מישהו אחר.
  const { username } = await getSession();
  if (!username) return NextResponse.json({ error: 'יש לצאת ולהיכנס מחדש, ואז להחליף סיסמה' }, { status: 401 });

  const body = await request.json().catch(() => null);
  const currentPassword: unknown = body?.currentPassword;
  const newPassword: unknown = body?.newPassword;
  if (typeof currentPassword !== 'string' || !currentPassword) {
    return NextResponse.json({ error: 'חסרה הסיסמה הנוכחית' }, { status: 400 });
  }
  const invalid = passwordError(newPassword);
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

  const rows = await sql`SELECT id, password_hash FROM users WHERE username = ${username}` as { id: number; password_hash: string }[];
  if (!rows.length) return NextResponse.json({ error: 'משתמש לא נמצא' }, { status: 404 });

  const valid = await bcrypt.compare(currentPassword, rows[0].password_hash);
  if (!valid) return NextResponse.json({ error: 'הסיסמה הנוכחית שגויה' }, { status: 401 });

  const hash = await bcrypt.hash(newPassword as string, 10);
  await sql`UPDATE users SET password_hash = ${hash} WHERE id = ${rows[0].id}`;
  return NextResponse.json({ ok: true });
}
