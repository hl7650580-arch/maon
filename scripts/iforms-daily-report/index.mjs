import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import nodemailer from 'nodemailer';
import Anthropic from '@anthropic-ai/sdk';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATE_FILE = path.join(__dirname, 'sent-log.json');
const DEBUG_DIR = path.join(__dirname, 'debug');

const HEADLESS = process.env.HEADLESS !== 'false';
const AUTO_APPROVE = process.env.AUTO_APPROVE === 'true';
const PENDING_STATUS_TEXT = 'ממתין לאישור';

function env(name, { required = true } = {}) {
  const value = process.env[name];
  if (required && !value) throw new Error(`חסר משתנה סביבה: ${name} (בדוק את קובץ ה-.env)`);
  return value;
}

// ─── מצב מקומי (מניעת שליחה כפולה של אותו דוח) ────────────────────────────────

async function loadState() {
  try {
    return JSON.parse(await fs.readFile(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

async function saveState(state) {
  await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
}

async function saveDebugScreenshot(page, name) {
  try {
    await fs.mkdir(DEBUG_DIR, { recursive: true });
    await page.screenshot({ path: path.join(DEBUG_DIR, `${name}.png`), fullPage: true });
  } catch (err) {
    console.warn('  לא הצלחתי לשמור צילום דיבאג:', err.message);
  }
}

// ─── התחברות ──────────────────────────────────────────────────────────────────

async function login(page) {
  await page.goto(env('IFORMS_URL'), { waitUntil: 'domcontentloaded' });

  const passwordInput = page.locator('input[type="password"]').first();
  await passwordInput.waitFor({ timeout: 15000 });

  // שדה המשתמש: מנסה כמה אפשרויות נפוצות כי לא ידוע מראש שם/סוג השדה המדויק.
  const userInput = page
    .locator('input[name="user"], input[name="username"], input[type="text"], input[type="tel"]')
    .first();
  await userInput.fill(env('IFORMS_USER'));
  await passwordInput.fill(env('IFORMS_PASS'));

  const submit = page.locator(
    'button[type="submit"], input[type="submit"], button:has-text("כניסה"), a:has-text("כניסה")'
  ).first();

  if (await submit.count()) {
    await submit.click();
  } else {
    await passwordInput.press('Enter');
  }

  // מחכה לעמוד הראשי - מזהה לפי הופעת מילת המפתח של הטבלה.
  await page.waitForSelector('text=סטטוס', { timeout: 20000 }).catch(async () => {
    await saveDebugScreenshot(page, 'login-failed');
    throw new Error('ההתחברות כנראה נכשלה - ראה debug/login-failed.png. ייתכן שסלקטור השדה/הכפתור צריך תיקון.');
  });
}

// ─── איתור דוחות "ממתין לאישור" ────────────────────────────────────────────────

async function getPendingRows(page) {
  // מנסה להציג כמה שיותר שורות בעמוד אחד, כדי לא לפספס דוחות בגלל pagination.
  const pageSizeSelect = page.locator('select').filter({ hasText: /\d/ }).last();
  if (await pageSizeSelect.count()) {
    const options = await pageSizeSelect.locator('option').allTextContents();
    const biggest = options.map((o) => parseInt(o, 10)).filter((n) => !Number.isNaN(n)).sort((a, b) => b - a)[0];
    if (biggest) {
      await pageSizeSelect.selectOption({ label: String(biggest) }).catch(() => {});
      await page.waitForTimeout(1000);
    }
  }

  return page.evaluate((statusText) => {
    const rows = Array.from(document.querySelectorAll('table tr'));
    const results = [];
    rows.forEach((row, index) => {
      const cells = Array.from(row.querySelectorAll('td'));
      const statusCell = cells.find((td) => td.textContent.includes(statusText));
      if (!statusCell) return;
      const rowText = row.textContent.replace(/\s+/g, ' ').trim();
      const anchors = Array.from(row.querySelectorAll('a[href]')).filter((a) => {
        const href = a.getAttribute('href') || '';
        return href && !href.startsWith('#') && !href.toLowerCase().startsWith('javascript');
      });
      results.push({
        rowIndex: index,
        rowText,
        href: anchors[0] ? anchors[0].href : null,
      });
    });
    return results;
  }, PENDING_STATUS_TEXT);
}

// פותח את הדוח של שורה מסוימת. אם יש href אמיתי משתמשים בו; אחרת מנסים ללחוץ
// על כל קישור/אייקון בשורה עד שנפתח דף שמכיל "טופס דיווח" (בדיקה בפועל, לא ניחוש).
async function openReport(page, listUrl, row) {
  if (row.href) {
    await page.goto(row.href, { waitUntil: 'domcontentloaded' });
    if (await page.locator('text=טופס דיווח').count()) return true;
  }

  await page.goto(listUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('text=סטטוס');
  const rows = page.locator('table tr');
  const targetRow = rows.nth(row.rowIndex);
  const links = targetRow.locator('a');
  const count = await links.count();

  for (let i = 0; i < count; i++) {
    const before = page.url();
    await links.nth(i).click().catch(() => {});
    await page.waitForTimeout(800);
    if (await page.locator('text=טופס דיווח').count()) return true;
    if (page.url() !== before) {
      await page.goBack().catch(() => {});
      await page.waitForTimeout(500);
    }
  }
  return false;
}

async function extractReportText(page) {
  return page.evaluate(() => {
    const marker = Array.from(document.querySelectorAll('*')).find(
      (el) => el.children.length === 0 && el.textContent.includes('טופס דיווח')
    );
    let container = marker?.closest('form') || marker?.parentElement || document.body;
    // מטפס כמה רמות למעלה אם הקונטיינר קטן מדי (למקרה שהכותרת מבודדת ב-span/div צר).
    for (let i = 0; i < 4 && container && container.textContent.length < 200; i++) {
      container = container.parentElement;
    }
    return (container || document.body).innerText.replace(/\n{3,}/g, '\n\n').trim();
  });
}

// ─── אישור/סגירת דוח ב-iForms ──────────────────────────────────────────────────

async function approveReport(page) {
  page.once('dialog', (dialog) => dialog.accept().catch(() => {}));
  const approveBtn = page
    .locator('button, a, input[type=submit]')
    .filter({ hasText: 'אישור' })
    .first();

  if (!(await approveBtn.count())) {
    console.warn('  לא נמצא כפתור "אישור" בעמוד - הדוח לא אושר, רק דווח במייל.');
    return false;
  }

  await approveBtn.scrollIntoViewIfNeeded();
  await approveBtn.click();
  await page.waitForTimeout(1500);
  return true;
}

// ─── ניתוח AI ──────────────────────────────────────────────────────────────────

async function summarizeReport(anthropic, rowText, reportText) {
  const model = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5';
  const message = await anthropic.messages.create({
    model,
    max_tokens: 400,
    system:
      'אתה עוזר של מנהל/ת מעון לאנשים עם מוגבלויות. תפקידך לקרוא דוח פנימי (משמרת, אירוע חריג, תעסוקה וכו׳) ' +
      'ולהוציא ממנו רק את מה שלא תקין/חריג/דורש תשומת לב - לא לסכם דברים שגרתיים ותקינים. ' +
      'אם מדובר בדוח "אירוע חריג", ציין בפירוש מי היה מעורב ומה קרה. ' +
      'ענה בעברית, בקצרה (עד 4 שורות), בפורמט תבליטים. אם הדוח תקין לגמרי ואין שום דבר חריג, ' +
      'ענה במילה אחת בלבד: "תקין".',
    messages: [
      {
        role: 'user',
        content: `שורת הטבלה (סוג טופס, שם דייר וכו'):\n${rowText}\n\nתוכן מלא של הדוח:\n${reportText}`,
      },
    ],
  });
  return message.content.map((c) => (c.type === 'text' ? c.text : '')).join('').trim();
}

// ─── מייל ──────────────────────────────────────────────────────────────────────

async function sendEmail(items) {
  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: env('GMAIL_USER'), pass: env('GMAIL_APP_PASSWORD') },
  });

  const dateStr = new Date().toLocaleDateString('he-IL');
  const flagged = items.filter((i) => i.summary !== 'תקין');

  const bodyHtml = (flagged.length ? flagged : items)
    .map(
      (i) => `
      <div style="margin-bottom:16px;padding:12px;border:1px solid #ddd;border-radius:8px;">
        <div style="color:#555;font-size:13px;margin-bottom:6px;">${escapeHtml(i.rowText)}</div>
        <div style="white-space:pre-wrap;">${escapeHtml(i.summary)}</div>
      </div>`
    )
    .join('\n');

  await transporter.sendMail({
    from: env('GMAIL_USER'),
    to: env('MAIL_TO'),
    subject: `סיכום דוחות ממתינים לאישור - ${dateStr} (${flagged.length}/${items.length} דורשים תשומת לב)`,
    html: `<div dir="rtl" style="font-family:sans-serif;">${bodyHtml || '<p>אין דוחות ממתינים לאישור היום.</p>'}</div>`,
  });
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ─── ריצה ראשית ─────────────────────────────────────────────────────────────

async function main() {
  const anthropic = new Anthropic({ apiKey: env('ANTHROPIC_API_KEY') });
  const state = await loadState();

  const browser = await chromium.launch({ headless: HEADLESS });
  const page = await browser.newPage();

  try {
    console.log('מתחבר ל-iForms...');
    await login(page);
    const listUrl = page.url();

    console.log('מחפש דוחות שממתינים לאישור...');
    const rows = await getPendingRows(page);
    const newRows = rows.filter((r) => !state[rowKey(r)]);
    console.log(`נמצאו ${rows.length} דוחות ממתינים לאישור, ${newRows.length} חדשים (לא נשלחו עדיין).`);

    const results = [];
    for (const row of newRows) {
      console.log(`פותח: ${row.rowText.slice(0, 80)}...`);
      const opened = await openReport(page, listUrl, row);
      if (!opened) {
        console.warn('  לא הצלחתי לפתוח את הדוח הזה - מדלג. ראה debug/ לצילום מסך.');
        await saveDebugScreenshot(page, `open-failed-${row.rowIndex}`);
        continue;
      }

      const reportText = await extractReportText(page);
      const summary = await summarizeReport(anthropic, row.rowText, reportText);
      results.push({ row, rowText: row.rowText, summary });

      if (AUTO_APPROVE) {
        const approved = await approveReport(page);
        if (!approved) await saveDebugScreenshot(page, `approve-failed-${row.rowIndex}`);
      }

      state[rowKey(row)] = { sentAt: new Date().toISOString(), summary };
      await saveState(state);
    }

    if (results.length) {
      console.log('שולח מייל סיכום...');
      await sendEmail(results);
    } else {
      console.log('אין דוחות חדשים לשלוח היום.');
    }
  } finally {
    await browser.close();
  }
}

function rowKey(row) {
  return row.href || row.rowText;
}

main().catch((err) => {
  console.error('שגיאה:', err);
  process.exit(1);
});
