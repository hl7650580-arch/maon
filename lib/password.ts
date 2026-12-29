export const MIN_PASSWORD_LENGTH = 8;
/** זהה לאורך המרבי שמסך הכניסה מקבל, כדי שלא תישמר סיסמה שאי אפשר להיכנס איתה. */
export const MAX_FIELD_LENGTH = 200;

/** בודק סיסמה חדשה. סיסמאות קיימות וקצרות יותר ממשיכות לעבוד בכניסה. */
export function passwordError(value: unknown): string | null {
  if (typeof value !== 'string' || value.length < MIN_PASSWORD_LENGTH) {
    return `סיסמה חייבת להיות לפחות ${MIN_PASSWORD_LENGTH} תווים`;
  }
  return value.length > MAX_FIELD_LENGTH ? 'הסיסמה ארוכה מדי' : null;
}
