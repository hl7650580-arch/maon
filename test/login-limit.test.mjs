import test from 'node:test';
import assert from 'node:assert/strict';
import { createLoginLimiter, PAIR_LIMIT, USER_LIMIT } from '../lib/login-limit.ts';

const MIN = 60_000;

/** מאגר בזיכרון עם אותה התנהגות כמו הטבלה: חלון קבוע שלא מתארך מניסיונות נוספים. */
function setup() {
  const rows = new Map();
  let now = 0;
  const store = {
    async hit(key, windowMs) {
      const row = rows.get(key);
      const next = !row || now - row.start >= windowMs ? { count: 1, start: now } : { ...row, count: row.count + 1 };
      rows.set(key, next);
      return { count: next.count, retryAfterMs: next.start + windowMs - now };
    },
    async clear(key) { rows.delete(key); },
    async release(key) {
      const row = rows.get(key);
      if (row) rows.set(key, { ...row, count: Math.max(0, row.count - 1) });
    },
  };
  return { limiter: createLoginLimiter(store), advance: (ms) => { now += ms; } };
}

async function fail(limiter, user, ip, times) {
  let last;
  for (let i = 0; i < times; i++) last = await limiter.attempt(user, ip);
  return last;
}

test('חמישה ניסיונות מותרים והשישי נחסם', async () => {
  const { limiter } = setup();
  assert.equal((await fail(limiter, 'shoshi', '1.1.1.1', PAIR_LIMIT.max)).allowed, true);
  const blocked = await limiter.attempt('shoshi', '1.1.1.1');
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSec, 15 * 60);
});

test('הנעילה נפתחת אחרי 15 דקות, וניסיונות בזמן הנעילה לא מאריכים אותה', async () => {
  const { limiter, advance } = setup();
  await fail(limiter, 'shoshi', '1.1.1.1', 6);
  advance(14 * MIN);
  assert.equal((await limiter.attempt('shoshi', '1.1.1.1')).allowed, false);
  advance(1 * MIN);
  assert.equal((await limiter.attempt('shoshi', '1.1.1.1')).allowed, true);
});

test('נעילה מכתובת אחת לא חוסמת את המשתמש מכתובת אחרת', async () => {
  const { limiter } = setup();
  await fail(limiter, 'shoshi', '6.6.6.6', 100);
  assert.equal((await limiter.attempt('shoshi', '1.1.1.1')).allowed, true);
});

test('כתובת אחת לא מצליחה לנעול את המשתמש לכולם גם לאורך שעה', async () => {
  const { limiter, advance } = setup();
  for (let i = 0; i < 4; i++) { await fail(limiter, 'shoshi', '6.6.6.6', 50); advance(14.9 * MIN); }
  assert.equal((await limiter.attempt('shoshi', '1.1.1.1')).allowed, true);
});

test('ניחוש מהרבה כתובות נחסם לפי שם המשתמש', async () => {
  const { limiter } = setup();
  for (let i = 0; i < USER_LIMIT.max; i++) assert.equal((await limiter.attempt('shoshi', `10.0.0.${i}`)).allowed, true);
  assert.equal((await limiter.attempt('shoshi', '10.0.1.1')).allowed, false);
});

test('כניסה מוצלחת מאפסת את הספירה', async () => {
  const { limiter } = setup();
  await fail(limiter, 'shoshi', '1.1.1.1', 4);
  await limiter.succeed('shoshi', '1.1.1.1');
  assert.equal((await fail(limiter, 'shoshi', '1.1.1.1', PAIR_LIMIT.max)).allowed, true);
});

test('שינוי אותיות גדולות או רווחים לא עוקף את הספירה', async () => {
  const { limiter } = setup();
  await fail(limiter, 'admin', '1.1.1.1', 5);
  assert.equal((await limiter.attempt(' ADMIN ', '1.1.1.1')).allowed, false);
});
