import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATE_FILE = path.join(__dirname, '..', 'sent-log.json');

export async function loadState() {
  try {
    return JSON.parse(await fs.readFile(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

export async function saveState(state) {
  await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
}

export function reportKey(row) {
  return row.href || row.rowText;
}

export function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

// דוח נחשב "חדש" אם עוד לא אושר, ואם דילגו עליו זה לא היה היום (כלומר "דלג להיום" פג תוקף).
export function isNew(state, key) {
  const entry = state[key];
  if (!entry) return true;
  if (entry.approvedAt) return false;
  if (entry.skippedDate && entry.skippedDate !== todayStr()) return true;
  if (entry.skippedDate === todayStr()) return false;
  return !entry.notifiedAt;
}
