import test from 'node:test';
import assert from 'node:assert/strict';
import { transactionEditMode } from '../src/core/domain/transaction-edit.ts';
import { withLinkedOption } from '../src/core/form-options.ts';
import { categoryPath, RECEIVABLE_SETTLEMENT_CATEGORY } from '../src/core/domain/categories.ts';

const installment = (patch = {}) => ({
  id: 'laptop', type: 'expense', nature: 'fixed', amount: 100_000, walletId: 'card', labels: ['Wants', 'Shopping'],
  date: '2026-12-01T05:00:00.000Z', installmentTenorMonths: 3, installmentPaidMonths: 0,
  installmentInitialPaidMonths: 0, installmentItemTotal: 300_000, installmentInterestTotal: 0,
  installmentPricingMode: 'monthly', ...patch,
});

test('mengubah catatan cicilan tidak memposting ulang jurnalnya', () => {
  const before = installment();
  assert.equal(transactionEditMode(before, { ...before, note: 'Laptop kerja' }, true), 'details');
});

test('nominal, tenor, atau kartu cicilan diposting ulang selama belum terkunci', () => {
  const before = installment();
  assert.equal(transactionEditMode(before, { ...before, amount: 90_000, installmentItemTotal: 270_000 }, true), 'replace');
  assert.equal(transactionEditMode(before, { ...before, walletId: 'other' }, true), 'replace');
});

test('tenor dan angsuran awal diubah di tempat selama nominal per bulannya sama', () => {
  const longer = { installmentTenorMonths: 6, installmentItemTotal: 600_000 };
  for (const before of [installment(), installment({ installmentPaidMonths: 1 })]) {
    for (const periodOpen of [true, false]) {
      assert.equal(transactionEditMode(before, { ...before, ...longer }, periodOpen), 'details');
      assert.equal(transactionEditMode(before, { ...before, installmentInitialPaidMonths: 1 }, periodOpen), 'details');
    }
  }
});

test('cicilan yang sudah dibayar boleh berubah nominalnya, tetapi tetap di kartu yang sama', () => {
  const paid = installment({ installmentPaidMonths: 1 });
  assert.equal(transactionEditMode(paid, { ...paid, amount: 90_000, installmentItemTotal: 270_000 }, true), 'replace');
  assert.equal(transactionEditMode(paid, { ...paid, walletId: 'other' }, true), 'paid');
  assert.equal(transactionEditMode(paid, { ...paid, installmentTenorMonths: undefined }, true), 'paid');
});

test('transaksi periode tertutup hanya menerima perubahan di luar jurnal', () => {
  const expense = installment({
    installmentTenorMonths: undefined, installmentPaidMonths: undefined, installmentInitialPaidMonths: undefined,
    installmentItemTotal: undefined, installmentInterestTotal: undefined, installmentPricingMode: undefined,
    budgetId: 'makan',
  });
  // Pilihan anggaran periode lama tidak tersedia lagi di form, jadi tidak dianggap perubahan.
  assert.equal(transactionEditMode(expense, { ...expense, note: 'x', budgetId: undefined }, false), 'details');
  assert.equal(transactionEditMode(expense, { ...expense, budgetId: undefined }, true), 'replace');
  assert.equal(transactionEditMode(expense, { ...expense, amount: 1 }, false), 'closed');
  assert.equal(transactionEditMode(expense, { ...expense, owedAmount: 100_000 }, false), 'receivable');
  assert.equal(transactionEditMode(expense, { ...expense, owedAmount: 100_000 }, true), 'replace');
  assert.equal(transactionEditMode(expense, { ...expense, owedAmount: 40_000 }, false), 'closed');
  assert.equal(transactionEditMode({ ...expense, owedAmount: 100_000 }, expense, false), 'closed');
  assert.equal(transactionEditMode(expense, { ...expense, walletId: 'other' }, false), 'closed');
});

test('selisih pembulatan Rp1 tidak mengunci cicilan lama', () => {
  // 799.000 / 3 dulu dibulatkan ke atas (266.334), sekarang ke bawah (266.333).
  const before = installment({
    amount: 266_334, installmentItemTotal: 799_000, installmentPricingMode: 'item_total', installmentPaidMonths: 1,
  });
  assert.equal(transactionEditMode(before, { ...before, amount: 266_333 }, true), 'details');
  const legacy = installment({ amount: 266_334, installmentItemTotal: undefined, installmentInterestTotal: undefined });
  const completed = { ...legacy, amount: 266_333, installmentItemTotal: 799_000, installmentInterestTotal: 0 };
  assert.equal(transactionEditMode(legacy, completed, false), 'details');
});

test('entitas tertaut yang tidak ada di daftar tetap tampil dengan namanya', () => {
  const linked = { value: 'uuid-1', label: 'Budi · Rp100.000 (Talangan)' };
  assert.deepEqual(withLinkedOption([{ value: '', label: 'Belum ada piutang aktif' }], linked, 'uuid-1'), [linked]);
  assert.deepEqual(withLinkedOption([{ value: 'uuid-1', label: 'lama' }], linked, 'uuid-1'), [linked]);
  const other = [{ value: 'uuid-2', label: 'Sari' }];
  assert.deepEqual(withLinkedOption(other, linked, 'uuid-2'), other);
  assert.equal(withLinkedOption(other, undefined, 'uuid-2'), other);
});

test('pelunasan dari tombol Lunas versi lama dikenali sebagai pelunasan piutang', () => {
  assert.deepEqual(categoryPath('Pengembalian Piutang', 'income'), ['Other Income', RECEIVABLE_SETTLEMENT_CATEGORY]);
});
