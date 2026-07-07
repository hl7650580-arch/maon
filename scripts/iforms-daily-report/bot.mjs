import 'dotenv/config';
import cron from 'node-cron';
import TelegramBot from 'node-telegram-bot-api';
import {
  launchBrowser,
  login,
  getPendingRows,
  openReport,
  extractReportText,
  getClosingFormOptions,
  fillClosingFields,
  submitApproval,
  saveDebugScreenshot,
} from './lib/iforms.mjs';
import { analyzeReport, answerFollowUp } from './lib/claude.mjs';
import { loadState, saveState, reportKey, todayStr, isNew } from './lib/state.mjs';

const CHAT_ID = String(process.env.TELEGRAM_CHAT_ID);
const bot = new TelegramBot(process.env.TELEGRAM_BOT_TOKEN, { polling: true });

// context בזיכרון על כל דוח שנשלח כרגע לטלגרם וממתין לתגובה (אשר/הסבר/דילוג).
const contexts = new Map();
const messageToContext = new Map();
let nextId = 1;
let fineBatch = null; // { id, contexts: [...] } - דוחות "תקינים" שממתינים לאישור מרוכז

function isAllowed(chatId) {
  return String(chatId) === CHAT_ID;
}

function escapeHtml(str = '') {
  return str.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function formatCard(ctx) {
  const a = ctx.analysis;
  const lines = [
    `⚠️ <b>${escapeHtml(ctx.rowText)}</b>`,
    '',
    `<b>מה לא תקין:</b>\n${escapeHtml(a.not_fine_summary)}`,
  ];
  if (a.who_involved) lines.push('', `<b>מי מעורב:</b> ${escapeHtml(a.who_involved)}`);
  lines.push(
    '',
    '━━━━━━━━━━',
    `<b>טיוטת תמצית האירוע:</b>\n${escapeHtml(a.proposed_summary)}`,
    '',
    `<b>טיוטת מסקנות:</b>\n${escapeHtml(a.proposed_conclusions || '-')}`,
    '',
    `<b>סוג:</b> ${escapeHtml(a.proposed_event_type || '-')}  ` +
      `<b>סיווג:</b> ${escapeHtml(a.proposed_event_classification || '-')}  ` +
      `<b>חומרה:</b> ${a.proposed_severity}/3`
  );
  return lines.join('\n');
}

function cardKeyboard(id) {
  return {
    inline_keyboard: [
      [
        { text: '✅ אשר וסגור', callback_data: `approve:${id}` },
        { text: '🔎 הסבר לי יותר', callback_data: `explain:${id}` },
        { text: '⏭ דלג להיום', callback_data: `skip:${id}` },
      ],
    ],
  };
}

async function sendReportCard(ctx) {
  const sent = await bot.sendMessage(CHAT_ID, formatCard(ctx), {
    parse_mode: 'HTML',
    reply_markup: cardKeyboard(ctx.id),
  });
  ctx.messageId = sent.message_id;
  messageToContext.set(sent.message_id, ctx.id);
}

function draftFromAnalysis(a) {
  return {
    summary: a.proposed_summary,
    conclusions: a.proposed_conclusions,
    severity: a.proposed_severity,
    eventType: a.proposed_event_type,
    eventClassification: a.proposed_event_classification,
  };
}

// ─── סריקה יומית ────────────────────────────────────────────────────────────

async function runDailyScan() {
  console.log(new Date().toISOString(), 'מתחיל סריקה יומית...');
  const state = await loadState();
  const browser = await launchBrowser();
  const page = await browser.newPage();
  const fineForThisBatch = [];

  try {
    await login(page);
    const listUrl = page.url();
    const rows = await getPendingRows(page);
    const newRows = rows.filter((r) => isNew(state, reportKey(r)));
    console.log(`  ${rows.length} דוחות ממתינים לאישור, ${newRows.length} חדשים.`);

    for (const row of newRows) {
      const opened = await openReport(page, listUrl, row);
      if (!opened) {
        console.warn('  לא הצלחתי לפתוח דוח, מדלג:', row.rowText.slice(0, 60));
        await saveDebugScreenshot(page, `open-failed-${row.rowIndex}`);
        continue;
      }

      const reportText = await extractReportText(page);
      const formOptions = await getClosingFormOptions(page);
      const analysis = await analyzeReport({ rowText: row.rowText, reportText, ...formOptions });
      if (!analysis) continue;

      const ctx = { id: nextId++, row, rowText: row.rowText, reportText, formOptions, analysis };
      contexts.set(ctx.id, ctx);
      state[reportKey(row)] = { notifiedAt: new Date().toISOString() };

      if (analysis.not_fine_summary?.trim()) {
        await sendReportCard(ctx);
      } else {
        fineForThisBatch.push(ctx);
      }
    }

    if (fineForThisBatch.length) {
      fineBatch = { id: nextId++, contexts: fineForThisBatch };
      const list = fineForThisBatch.map((c) => `• ${c.rowText}`).join('\n');
      await bot.sendMessage(CHAT_ID, `✅ ${fineForThisBatch.length} דוחות תקינים ממתינים לאישור:\n${list}`, {
        reply_markup: { inline_keyboard: [[{ text: '✅ אשר את כולם', callback_data: `approve_all:${fineBatch.id}` }]] },
      });
    }

    await saveState(state);

    if (!newRows.length) {
      console.log('  אין דוחות חדשים.');
    }
  } catch (err) {
    console.error('שגיאה בסריקה:', err);
    await saveDebugScreenshot(page, 'scan-error');
    await bot.sendMessage(CHAT_ID, `⚠️ שגיאה בסריקת iForms: ${err.message}`).catch(() => {});
  } finally {
    await browser.close();
  }
}

// ─── אישור דוח בודד (בלחיצת כפתור, בכל זמן) ───────────────────────────────────

async function approveContext(ctx) {
  const browser = await launchBrowser();
  const page = await browser.newPage();
  try {
    await login(page);
    await page.goto(ctx.row.href, { waitUntil: 'domcontentloaded' });
    if (!(await page.locator('text=טופס דיווח').count())) {
      throw new Error('לא הצלחתי לפתוח מחדש את הדוח לפי הקישור השמור');
    }
    await fillClosingFields(page, draftFromAnalysis(ctx.analysis));
    const ok = await submitApproval(page);
    if (!ok) throw new Error('לא נמצא כפתור אישור בעמוד');

    const state = await loadState();
    state[reportKey(ctx.row)] = { approvedAt: new Date().toISOString() };
    await saveState(state);
    return true;
  } catch (err) {
    await saveDebugScreenshot(page, `approve-failed-${ctx.id}`);
    throw err;
  } finally {
    await browser.close();
  }
}

// ─── טלגרם: כפתורים והודעות חופשיות ────────────────────────────────────────────

bot.on('callback_query', async (query) => {
  if (!isAllowed(query.message.chat.id)) return;
  const [action, idStr] = query.data.split(':');
  const id = Number(idStr);

  try {
    if (action === 'approve') {
      const ctx = contexts.get(id);
      if (!ctx) return bot.answerCallbackQuery(query.id, { text: 'הדוח כבר טופל.' });
      await bot.answerCallbackQuery(query.id, { text: 'מאשר ב-iForms...' });
      await approveContext(ctx);
      await bot.sendMessage(CHAT_ID, `✅ אושר ונסגר: ${ctx.rowText}`, { reply_to_message_id: ctx.messageId });
      contexts.delete(id);
    } else if (action === 'explain') {
      const ctx = contexts.get(id);
      if (!ctx) return bot.answerCallbackQuery(query.id, { text: 'הדוח כבר לא זמין.' });
      await bot.answerCallbackQuery(query.id);
      const answer = await answerFollowUp({
        reportText: ctx.reportText,
        question: 'מה זה אומר בפועל, ומה כדאי לי לעשות בעקבות זה?',
      });
      await bot.sendMessage(CHAT_ID, answer, { reply_to_message_id: ctx.messageId });
    } else if (action === 'skip') {
      const ctx = contexts.get(id);
      if (!ctx) return bot.answerCallbackQuery(query.id, { text: 'הדוח כבר לא זמין.' });
      const state = await loadState();
      state[reportKey(ctx.row)] = { skippedDate: todayStr() };
      await saveState(state);
      await bot.answerCallbackQuery(query.id, { text: 'דילגנו על זה להיום.' });
      contexts.delete(id);
    } else if (action === 'approve_all') {
      if (!fineBatch || fineBatch.id !== id) {
        return bot.answerCallbackQuery(query.id, { text: 'האצווה הזו כבר טופלה.' });
      }
      await bot.answerCallbackQuery(query.id, { text: `מאשר ${fineBatch.contexts.length} דוחות...` });
      let okCount = 0;
      for (const ctx of fineBatch.contexts) {
        try {
          await approveContext(ctx);
          okCount++;
        } catch (err) {
          console.error('כשל באישור דוח תקין:', ctx.rowText, err.message);
        }
        contexts.delete(ctx.id);
      }
      fineBatch = null;
      await bot.sendMessage(CHAT_ID, `✅ אושרו ${okCount} דוחות.`);
    }
  } catch (err) {
    console.error('שגיאה בטיפול בכפתור:', err);
    await bot.sendMessage(CHAT_ID, `⚠️ שגיאה: ${err.message}`).catch(() => {});
  }
});

bot.on('message', async (msg) => {
  if (!isAllowed(msg.chat.id) || !msg.text) return;

  if (msg.text === '/scan') {
    await bot.sendMessage(CHAT_ID, 'סורק את iForms עכשיו...');
    return runDailyScan();
  }

  const replyId = msg.reply_to_message?.message_id;
  const ctxId = replyId && messageToContext.get(replyId);
  const ctx = ctxId && contexts.get(ctxId);
  if (!ctx) return;

  const answer = await answerFollowUp({ reportText: ctx.reportText, question: msg.text });
  await bot.sendMessage(CHAT_ID, answer, { reply_to_message_id: msg.message_id });
});

// ─── תזמון יומי + הרצה ─────────────────────────────────────────────────────────

cron.schedule(process.env.SCAN_CRON || '0 7 * * *', () => runDailyScan().catch(console.error));

console.log('בוט iForms פועל. שלח/י /scan בטלגרם כדי להריץ סריקה מיידית.');
bot.sendMessage(CHAT_ID, '🤖 הבוט עלה ומוכן. שלח/י /scan כדי לבדוק עכשיו, או המתן/י לסריקה היומית.').catch((err) =>
  console.error('לא הצלחתי לשלוח הודעת פתיחה - בדוק/י TELEGRAM_CHAT_ID:', err.message)
);
