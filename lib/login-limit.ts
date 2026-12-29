// הגבלת ניסיונות כניסה. שתי ספירות במקביל:
// 1. משתמש + כתובת: עוצרת ניחוש רגיל, בלי שזר יוכל לנעול את המשתמש האמיתי.
// 2. משתמש בלבד: עוצרת ניחוש שמפוזר על הרבה כתובות.
export interface Limit { max: number; windowMs: number }
export interface Hit { count: number; retryAfterMs: number }
export interface LimitStore {
  /** סופר ניסיון באופן אטומי ומחזיר את המצב בחלון הנוכחי. */
  hit(key: string, windowMs: number): Promise<Hit>;
  clear(key: string): Promise<void>;
  /** מבטל ספירה של ניסיון אחד. */
  release(key: string): Promise<void>;
}
export interface Attempt { allowed: boolean; retryAfterSec: number }

const MINUTE = 60_000;
export const PAIR_LIMIT: Limit = { max: 5, windowMs: 15 * MINUTE };
export const USER_LIMIT: Limit = { max: 40, windowMs: 60 * MINUTE };

const normalize = (username: string) => username.trim().toLowerCase();
const userKey = (username: string) => `user:${normalize(username)}`;
const pairKey = (username: string, ip: string) => `pair:${ip}:${normalize(username)}`;

export function createLoginLimiter(store: LimitStore) {
  async function check(key: string, limit: Limit): Promise<Attempt> {
    const { count, retryAfterMs } = await store.hit(key, limit.windowMs);
    const allowed = count <= limit.max;
    return { allowed, retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil(retryAfterMs / 1000)) };
  }

  return {
    /** נספר לפני בדיקת הסיסמה, כדי שניסיונות מקבילים לא יעקפו את המגבלה. */
    async attempt(username: string, ip: string): Promise<Attempt> {
      const pair = await check(pairKey(username, ip), PAIR_LIMIT);
      return pair.allowed ? check(userKey(username), USER_LIMIT) : pair;
    },
    async succeed(username: string, ip: string): Promise<void> {
      await store.clear(pairKey(username, ip));
      await store.release(userKey(username));
    },
  };
}
