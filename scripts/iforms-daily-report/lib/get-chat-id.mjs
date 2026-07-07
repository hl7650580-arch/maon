import 'dotenv/config';
import TelegramBot from 'node-telegram-bot-api';

const bot = new TelegramBot(process.env.TELEGRAM_BOT_TOKEN, { polling: false });
const updates = await bot.getUpdates();

if (!updates.length) {
  console.log('לא נמצאו הודעות. שלח/י קודם הודעה כלשהי (למשל "שלום") לבוט בטלגרם, ואז הרץ/י את זה שוב.');
} else {
  const last = updates[updates.length - 1];
  const chat = last.message?.chat || last.callback_query?.message?.chat;
  console.log('ה-chat id שלך הוא:', chat?.id);
  console.log('הדבק/י את זה ב-.env בתור TELEGRAM_CHAT_ID');
}
