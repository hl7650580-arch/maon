import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEBUG_DIR = path.join(__dirname, '..', 'debug');
const PENDING_STATUS_TEXT = 'ממתין לאישור';

export async function launchBrowser() {
  const headless = process.env.HEADLESS !== 'false';
  return chromium.launch({ headless });
}

export async function saveDebugScreenshot(page, name) {
  try {
    await fs.mkdir(DEBUG_DIR, { recursive: true });
    await page.screenshot({ path: path.join(DEBUG_DIR, `${name}.png`), fullPage: true });
  } catch (err) {
    console.warn('  לא הצלחתי לשמור צילום דיבאג:', err.message);
  }
}

export async function login(page) {
  await page.goto(process.env.IFORMS_URL, { waitUntil: 'domcontentloaded' });

  const passwordInput = page.locator('input[type="password"]').first();
  await passwordInput.waitFor({ timeout: 15000 });

  // שדה המשתמש: מנסה כמה אפשרויות נפוצות כי לא ידוע מראש שם/סוג השדה המדויק.
  const userInput = page
    .locator('input[name="user"], input[name="username"], input[type="text"], input[type="tel"]')
    .first();
  await userInput.fill(process.env.IFORMS_USER);
  await passwordInput.fill(process.env.IFORMS_PASS);

  const submit = page
    .locator('button[type="submit"], input[type="submit"], button:has-text("כניסה"), a:has-text("כניסה")')
    .first();

  if (await submit.count()) {
    await submit.click();
  } else {
    await passwordInput.press('Enter');
  }

  await page.waitForSelector('text=סטטוס', { timeout: 20000 }).catch(async () => {
    await saveDebugScreenshot(page, 'login-failed');
    throw new Error('ההתחברות כנראה נכשלה - ראה debug/login-failed.png. ייתכן שסלקטור השדה/הכפתור צריך תיקון.');
  });
}

export async function getPendingRows(page) {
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
      results.push({ rowIndex: index, rowText, href: anchors[0] ? anchors[0].href : null });
    });
    return results;
  }, PENDING_STATUS_TEXT);
}

// פותח את הדוח של שורה מסוימת. אם יש href אמיתי משתמשים בו; אחרת מנסים ללחוץ
// על כל קישור/אייקון בשורה עד שנפתח דף שמכיל "טופס דיווח" (בדיקה בפועל, לא ניחוש).
export async function openReport(page, listUrl, row) {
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

export async function extractReportText(page) {
  return page.evaluate(() => {
    const marker = Array.from(document.querySelectorAll('*')).find(
      (el) => el.children.length === 0 && el.textContent.includes('טופס דיווח')
    );
    let container = marker?.closest('form') || marker?.parentElement || document.body;
    for (let i = 0; i < 4 && container && container.textContent.length < 200; i++) {
      container = container.parentElement;
    }
    return (container || document.body).innerText.replace(/\n{3,}/g, '\n\n').trim();
  });
}

// קורא את רשימת האפשרויות האמיתיות מתוך שדות "סוג האירוע" ו"סיווג האירוע",
// כדי ש-Claude יבחר רק ערך שבאמת קיים בטופס (ולא ימציא ערך).
export async function getClosingFormOptions(page) {
  return page.evaluate(() => {
    function findControlByLabel(labelSubstring) {
      const all = Array.from(document.querySelectorAll('label, div, span, td, th'));
      const labelEl = all.find((el) => el.children.length === 0 && el.textContent.trim().startsWith(labelSubstring));
      if (!labelEl) return null;
      const group = labelEl.closest('.form-group') || labelEl.parentElement;
      let control = group?.querySelector('select, textarea, input');
      if (control) return control;
      let node = labelEl.parentElement?.nextElementSibling;
      for (let i = 0; i < 5 && node; i++) {
        const found = node.matches('select, textarea, input') ? node : node.querySelector?.('select, textarea, input');
        if (found) return found;
        node = node.nextElementSibling;
      }
      return null;
    }
    function getOptions(el) {
      if (!el) return [];
      return Array.from(el.querySelectorAll('option'))
        .map((o) => o.textContent.trim())
        .filter((t) => t && !t.includes('בחר'));
    }
    return {
      eventTypeOptions: getOptions(findControlByLabel('סוג האירוע')),
      eventClassificationOptions: getOptions(findControlByLabel('סיווג האירוע')),
    };
  });
}

// ממלא את שדות הסגירה (תמצית/מסקנות/חומרה/סוג/סיווג) עם הטיוטה שסופקה (מ-Claude, אולי אחרי עריכה).
export async function fillClosingFields(page, values) {
  await page.evaluate((values) => {
    function findControlByLabel(labelSubstring) {
      const all = Array.from(document.querySelectorAll('label, div, span, td, th'));
      const labelEl = all.find((el) => el.children.length === 0 && el.textContent.trim().startsWith(labelSubstring));
      if (!labelEl) return null;
      const group = labelEl.closest('.form-group') || labelEl.parentElement;
      let control = group?.querySelector('select, textarea, input');
      if (control) return control;
      let node = labelEl.parentElement?.nextElementSibling;
      for (let i = 0; i < 5 && node; i++) {
        const found = node.matches('select, textarea, input') ? node : node.querySelector?.('select, textarea, input');
        if (found) return found;
        node = node.nextElementSibling;
      }
      return null;
    }
    function setText(el, text) {
      if (!el || !text) return;
      el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    function selectByText(el, text) {
      if (!el || !text) return;
      const opt = Array.from(el.options).find((o) => o.textContent.trim() === text);
      if (opt) {
        el.value = opt.value;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }

    setText(findControlByLabel('תמצית האירוע'), values.summary);
    setText(findControlByLabel('מסקנות'), values.conclusions);
    selectByText(findControlByLabel('סוג האירוע'), values.eventType);
    selectByText(findControlByLabel('סיווג האירוע'), values.eventClassification);

    if (values.severity) {
      const radios = Array.from(document.querySelectorAll('input[type=radio]'));
      const match = radios.find((r) => {
        const label = r.closest('label') || r.parentElement;
        return label && label.textContent.trim() === String(values.severity);
      });
      if (match) match.click();
    }
  }, values);
}

// לוחץ על כפתור "אישור" הירוק בתחתית הטופס ומאשר דיאלוג אישור של הדפדפן אם מופיע.
export async function submitApproval(page) {
  page.once('dialog', (dialog) => dialog.accept().catch(() => {}));
  const approveBtn = page.locator('button, a, input[type=submit]').filter({ hasText: 'אישור' }).first();

  if (!(await approveBtn.count())) {
    console.warn('  לא נמצא כפתור "אישור" בעמוד.');
    return false;
  }

  await approveBtn.scrollIntoViewIfNeeded();
  await approveBtn.click();
  await page.waitForTimeout(1500);
  return true;
}
