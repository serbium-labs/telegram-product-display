/* eslint-disable no-magic-numbers */
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  dateInput,
  moneyInput,
  parseDate,
  parseMoney,
} from '../src/admin/form-values';
import { formatMoney } from '../src/utils/format-money';

describe('admin form values', () => {
  it('formats rubles and converts decimal input without floating point rounding', () => {
    expect(
      formatMoney({ amountMinor: 2000000, currency: 'RUB' }).replace(
        /\s/gu,
        ' ',
      ),
    ).toBe('20 000 ₽');
    expect(parseMoney('12 345 ₽')).toBe(1234500);
    expect(parseMoney('1,01')).toBe(101);
    expect(parseMoney('0.29')).toBe(29);
    expect(parseMoney(moneyInput(123456))).toBe(123456);
    expect(() => parseMoney('1.001')).toThrow();
    expect(() => parseMoney('-1')).toThrow();
  });
  it('roundtrips dates using UTC without local timezone shifts', () => {
    expect(dateInput(1704067200)).toBe('2024-01-01');
    expect(parseDate('2024-01-01')).toBe(1704067200);
    expect(dateInput(parseDate('2024-02-29'))).toBe('2024-02-29');
    expect(() => parseDate('2025-02-29')).toThrow();
  });
  it('ignores runtime images while preserving bundled image tracking', () => {
    expect(
      execFileSync('git', ['check-ignore', 'data/gallery/qa-example/0.webp'], {
        encoding: 'utf8',
      }).trim(),
    ).toBe('data/gallery/qa-example/0.webp');
    expect(
      execFileSync('git', ['ls-files', 'data/gallery/forestView/0.webp'], {
        encoding: 'utf8',
      }).trim(),
    ).toBe('data/gallery/forestView/0.webp');
  });
});
