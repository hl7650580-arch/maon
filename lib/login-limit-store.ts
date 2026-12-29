import sql from '@/lib/db';
import { createLoginLimiter, type LimitStore } from '@/lib/login-limit';

let ready: Promise<unknown> | null = null;

function ensureTable() {
  ready ??= sql`
    CREATE TABLE IF NOT EXISTS login_attempts (
      key TEXT PRIMARY KEY,
      count INTEGER NOT NULL,
      window_start TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `.catch((err) => { ready = null; throw err; });
  return ready;
}

const store: LimitStore = {
  async hit(key, windowMs) {
    await ensureTable();
    const seconds = windowMs / 1000;
    const [row] = await sql`
      INSERT INTO login_attempts AS a (key, count, window_start) VALUES (${key}, 1, NOW())
      ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN a.window_start <= NOW() - make_interval(secs => ${seconds}::float8) THEN 1 ELSE a.count + 1 END,
        window_start = CASE WHEN a.window_start <= NOW() - make_interval(secs => ${seconds}::float8) THEN NOW() ELSE a.window_start END
      RETURNING count, (EXTRACT(EPOCH FROM window_start + make_interval(secs => ${seconds}::float8) - NOW()) * 1000)::float8 AS retry_ms
    ` as { count: number; retry_ms: number }[];
    return { count: Number(row.count), retryAfterMs: Number(row.retry_ms) };
  },
  async clear(key) {
    // באותה הזדמנות מנקים ספירות ישנות, כדי שהטבלה לא תגדל.
    await sql`DELETE FROM login_attempts WHERE key = ${key} OR window_start < NOW() - INTERVAL '1 day'`;
  },
  async release(key) {
    await sql`UPDATE login_attempts SET count = GREATEST(count - 1, 0) WHERE key = ${key}`;
  },
};

export const loginLimiter = createLoginLimiter(store);
