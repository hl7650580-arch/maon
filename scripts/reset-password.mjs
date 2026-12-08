/**
 * איפוס סיסמה למשתמש באתר המעון. הסיסמה מוקלדת בטרמינל ולא מוצגת.
 * הרצה מתיקיית resident-tracker:
 *   node --env-file=../mazkir/.env scripts/reset-password.mjs [username]
 */
import { neon } from '@neondatabase/serverless'
import bcrypt from 'bcryptjs'
import readline from 'node:readline'

const url = process.env.MAON_DATABASE_URL || process.env.DATABASE_URL
if (!url) {
  console.error('חסרה כתובת מסד (MAON_DATABASE_URL או DATABASE_URL)')
  process.exit(1)
}
const username = process.argv[2] || 'admin'

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    rl._writeToOutput = (s) => {
      if (s.includes(question)) rl.output.write(s)
    }
    rl.question(question, (answer) => {
      rl.close()
      process.stdout.write('\n')
      resolve(answer)
    })
  })
}

const sql = neon(url)
const rows = await sql.query('SELECT id FROM users WHERE username = $1', [username])
if (!rows.length) {
  console.error(`לא נמצא משתמש בשם ${username}`)
  process.exit(1)
}

const first = await askHidden(`סיסמה חדשה ל-${username}: `)
const second = await askHidden('שוב, לאימות: ')
if (first.length < 6) {
  console.error('הסיסמה קצרה מדי (לפחות 6 תווים). לא שונה כלום.')
  process.exit(1)
}
if (first !== second) {
  console.error('הסיסמאות לא זהות. לא שונה כלום.')
  process.exit(1)
}

const hash = await bcrypt.hash(first, 10)
await sql.query('UPDATE users SET password_hash = $1 WHERE username = $2', [hash, username])
console.log(`✅ הסיסמה של ${username} עודכנה. אפשר להיכנס לאתר המעון.`)
