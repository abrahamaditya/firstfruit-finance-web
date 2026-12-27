import assert from 'node:assert/strict';
import test from 'node:test';
import {
  comparisonSpan, firstRecordedDay, isHabitualExpense, splitLargePurchases,
} from '../src/core/domain/report-insights.ts';

const day = (year, month, date) => new Date(year, month - 1, date);
const iso = (value) => [
  value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'), String(value.getDate()).padStart(2, '0'),
].join('-');
const span = (value) => value && `${iso(value.from)}..${iso(value.to)}`;
const expense = (amount, extra = {}) => ({
  id: `t${amount}`, date: '2026-09-02T12:00:00', amount, type: 'expense', labels: ['Wants', 'Food'], ...extra,
});

test('periode berjalan dibandingkan dengan jumlah hari yang sama sejak awal periode lalu', () => {
  const previousPeriod = { start: '2026-08-01T12:00:00', end: '2026-08-31T12:00:00' };
  const compare = (to, first = day(2026, 7, 1)) =>
    span(comparisonSpan({ from: day(2026, 9, 1), to }, { previousPeriod }, first));
  assert.equal(compare(day(2026, 9, 2)), '2026-08-01..2026-08-02');
  assert.equal(compare(day(2026, 9, 30)), '2026-08-01..2026-08-30');
  // Periode sekarang yang lebih panjang tidak boleh melewati akhir periode lalu.
  assert.equal(compare(day(2026, 10, 5)), '2026-08-01..2026-08-31');
  // Catatan baru mulai di tengah periode lalu: tidak ada pembanding yang utuh.
  assert.equal(compare(day(2026, 9, 2), day(2026, 8, 10)), null);
});

test('periode pertama dan data kosong tidak punya pembanding', () => {
  const current = { from: day(2026, 9, 1), to: day(2026, 9, 2) };
  assert.equal(comparisonSpan(current, { previousPeriod: null }, day(2026, 1, 1)), null);
  assert.equal(comparisonSpan(current, null, null), null);
});

test('rentang harian memakai hari-hari tepat sebelumnya, rentang bulanan digeser per bulan', () => {
  const first = day(2025, 1, 1);
  assert.equal(
    span(comparisonSpan({ from: day(2026, 9, 8), to: day(2026, 9, 14) }, null, first)),
    '2026-09-01..2026-09-07',
  );
  // 31 Mei digeser tiga bulan jatuh di akhir Februari, bukan awal Maret.
  assert.equal(
    span(comparisonSpan({ from: day(2026, 3, 1), to: day(2026, 5, 31) }, { months: 3 }, first)),
    '2025-12-01..2026-02-28',
  );
});

test('hari pertama yang tercatat mengabaikan penyesuaian saldo', () => {
  assert.equal(firstRecordedDay([]), null);
  assert.equal(iso(firstRecordedDay([
    { date: '2026-09-05T08:00:00' },
    { date: '2026-09-03T21:00:00' },
    { date: '2026-08-01T08:00:00', adjustment: true },
  ])), '2026-09-03');
});

test('satu pembelian besar dipisahkan dari belanja rutin', () => {
  const routine = [20, 22, 25, 25, 28, 30, 32, 35].map((value) => expense(value * 1_000));
  const split = splitLargePurchases([...routine, expense(5_000_000)]);
  assert.deepEqual(split.large.map((item) => item.amount), [5_000_000]);
  assert.equal(split.regular.length, 8);
  assert.equal(splitLargePurchases(routine).large.length, 0);
  // Sedikit transaksi belum cukup untuk menyebut sesuatu tidak biasa.
  assert.equal(splitLargePurchases([expense(10_000), expense(5_000_000)]).large.length, 0);
});

test('belanja beranggaran hanya dihitung kebiasaan kalau mengikuti ritme harian', () => {
  const budgeted = (...labels) => isHabitualExpense({ type: 'expense', labels, budgetId: 'b' });
  assert.equal(budgeted('Needs', 'Transport'), true);
  assert.equal(budgeted('Needs', 'Maintenance & Services'), true);
  assert.equal(budgeted('Needs', 'Utilities'), false);
  assert.equal(budgeted('Giving', 'Sowing'), false);
  assert.equal(isHabitualExpense({ type: 'expense', labels: ['Needs', 'Utilities'] }), true);
});
