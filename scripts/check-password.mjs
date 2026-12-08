/**
 * בודק אם סיסמה תואמת למשתמש במסד שבכתובת. לא משנה כלום. הסיסמה לא מוצגת.
 * הרצה מתיקיית resident-tracker:
 *   node --env-file=../mazkir/.env scripts/check-password.mjs [username]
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
const [row] = await sql.query('SELECT password_hash FROM users WHERE username = $1', [username])
if (!row) {
  console.error(`לא נמצא משתמש בשם ${username}`)
  process.exit(1)
}
const password = await askHidden(`הקלד את הסיסמה ש-${username} מנסה באתר: `)
const ok = await bcrypt.compare(password, row.password_hash)
console.log(ok ? '✅ הסיסמה תואמת למסד של הבוט' : '❌ הסיסמה לא תואמת למסד של הבוט')
