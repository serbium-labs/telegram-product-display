const MINOR_UNITS = 100;
const FRACTION_DIGITS = 2;
const MILLISECONDS = 1_000;

export function moneyInput(minor: number): string {
  return `${Math.floor(minor / MINOR_UNITS)}.${String(minor % MINOR_UNITS).padStart(FRACTION_DIGITS, '0')}`;
}

export function parseMoney(value: string): number {
  const normalized = value.replace(/[\s\u00a0\u202f₽]/gu, '').replace(',', '.');
  if (!/^\d+(?:\.\d{1,2})?$/u.test(normalized)) {
    throw new Error(
      'Введите цену в рублях, не более двух знаков после запятой.',
    );
  }
  const [whole = '0', fraction = ''] = normalized.split('.');
  const result =
    Number(whole) * MINOR_UNITS + Number(fraction.padEnd(FRACTION_DIGITS, '0'));
  if (!Number.isSafeInteger(result)) {
    throw new Error('Цена слишком велика.');
  }
  return result;
}

export function dateInput(timestamp: number): string {
  return new Date(timestamp * MILLISECONDS)
    .toISOString()
    .slice(0, 'YYYY-MM-DD'.length);
}

export function parseDate(value: string): number {
  const result = Date.parse(`${value}T00:00:00Z`) / MILLISECONDS;
  if (
    !/^\d{4}-\d{2}-\d{2}$/u.test(value) ||
    !Number.isFinite(result) ||
    dateInput(result) !== value
  ) {
    throw new Error('Укажите корректную дату.');
  }
  return result;
}
