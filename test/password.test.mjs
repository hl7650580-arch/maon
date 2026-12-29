import test from 'node:test';
import assert from 'node:assert/strict';
import { passwordError } from '../lib/password.ts';

test('7 תווים נדחים ו-8 מתקבלים', () => {
  assert.match(passwordError('1234567'), /8/);
  assert.equal(passwordError('12345678'), null);
});

test('ערך חסר או מסוג אחר נדחה', () => {
  for (const v of [undefined, null, '', 12345678, ['12345678'], {}]) assert.notEqual(passwordError(v), null);
});

test('סיסמה ארוכה ממה שמסך הכניסה מקבל נדחית', () => {
  assert.equal(passwordError('a'.repeat(200)), null);
  assert.notEqual(passwordError('a'.repeat(201)), null);
});
