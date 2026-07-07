import Anthropic from '@anthropic-ai/sdk';

const ANALYSIS_TOOL = {
  name: 'report_analysis',
  description: 'ניתוח מובנה של דוח ממערכת ניהול מעון',
  input_schema: {
    type: 'object',
    properties: {
      not_fine_summary: {
        type: 'string',
        description: 'תקציר קצר (עד 4 שורות, תבליטים) של מה לא תקין/חריג בדוח. אם הכל שגרתי ותקין - מחרוזת ריקה.',
      },
      who_involved: { type: 'string', description: 'מי היה מעורב/נוכח, אם רלוונטי (אחרת מחרוזת ריקה)' },
      proposed_summary: { type: 'string', description: 'טיוטת "תמצית האירוע" - תיאור עובדתי קצר וברור' },
      proposed_conclusions: { type: 'string', description: 'טיוטת "מסקנות" - מה ניתן ללמוד/לשפר בעקבות האירוע' },
      proposed_severity: { type: 'integer', description: 'חומרת האירוע: 1=קל, 2=בינוני, 3=חמור', enum: [1, 2, 3] },
      proposed_event_type: { type: 'string', description: 'ערך מדויק מתוך רשימת האפשרויות שסופקה, או מחרוזת ריקה' },
      proposed_event_classification: {
        type: 'string',
        description: 'ערך מדויק מתוך רשימת האפשרויות שסופקה, או מחרוזת ריקה',
      },
    },
    required: ['not_fine_summary', 'proposed_summary', 'proposed_conclusions', 'proposed_severity'],
  },
};

function client() {
  return new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
}

function model() {
  return process.env.ANTHROPIC_MODEL || 'claude-sonnet-5';
}

export async function analyzeReport({ rowText, reportText, eventTypeOptions, eventClassificationOptions }) {
  const message = await client().messages.create({
    model: model(),
    max_tokens: 800,
    tools: [ANALYSIS_TOOL],
    tool_choice: { type: 'tool', name: 'report_analysis' },
    system:
      'אתה עוזר של מנהל/ת מעון לאנשים עם מוגבלויות, שעובר/ת על דוחות פנימיים (משמרת, אירוע חריג, תעסוקה וכו׳) ' +
      'שממתינים לאישור. תפקידך: לזהות מה לא תקין/חריג (לא לסכם דברים שגרתיים ותקינים), ולנסח טיוטה ל"תמצית האירוע" ' +
      'ול"מסקנות" שהמנהל/ת יוכל/תוכל לאשר כמות שהיא. לשדות "סוג האירוע" ו"סיווג האירוע" - בחר אך ורק ערך שמופיע ' +
      'במדויק ברשימת האפשרויות שסופקה; אם אין רשימה או שאף ערך לא מתאים, השאר מחרוזת ריקה. כתוב הכל בעברית.',
    messages: [
      {
        role: 'user',
        content:
          `שורת טבלה (סוג טופס, שם דייר, סטטוס וכו'):\n${rowText}\n\n` +
          `תוכן מלא של הדוח:\n${reportText}\n\n` +
          `אפשרויות תקפות ל"סוג האירוע": ${eventTypeOptions?.length ? eventTypeOptions.join(', ') : '(אין שדה כזה בטופס)'}\n` +
          `אפשרויות תקפות ל"סיווג האירוע": ${
            eventClassificationOptions?.length ? eventClassificationOptions.join(', ') : '(אין שדה כזה בטופס)'
          }`,
      },
    ],
  });

  const toolUse = message.content.find((c) => c.type === 'tool_use');
  return toolUse?.input;
}

export async function answerFollowUp({ reportText, question }) {
  const message = await client().messages.create({
    model: model(),
    max_tokens: 600,
    system:
      'אתה עוזר של מנהל/ת מעון. ענה בקצרה ובבהירות, על סמך תוכן הדוח בלבד, בעברית. ' +
      'אם נשאלת "מה זה אומר" או "מה לעשות" - הסבר את המשמעות המעשית והצע צעד/ים קונקרטיים.',
    messages: [{ role: 'user', content: `תוכן הדוח:\n${reportText}\n\nהשאלה: ${question}` }],
  });
  return message.content.map((c) => (c.type === 'text' ? c.text : '')).join('').trim();
}
