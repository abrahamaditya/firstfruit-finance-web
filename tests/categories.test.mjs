import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GIVING_LABELS_ID, PILLAR_EXPENSE_TREE, categoryPath, categoryTone, isKnownCategory,
} from '../src/core/domain/categories.ts';
import { isHabitualExpense, transactionPath } from '../src/core/domain/report-insights.ts';

test('utang keluarga masuk Giving, utang lain tetap di Needs', () => {
  assert.deepEqual(categoryPath('Family Debt', 'expense'), ['Giving', 'Sowing', 'Family Debt']);
  assert.deepEqual(categoryPath('Debt & Bills', 'expense'), ['Needs', 'Debt & Bills']);
  assert.equal(categoryTone('Family Debt'), 'giving');
  assert.ok(isKnownCategory('family debt'));
});

test('setiap rincian Giving punya nama Indonesia di form', () => {
  for (const [branch, details] of Object.entries(PILLAR_EXPENSE_TREE.Giving)) {
    for (const name of [branch, ...details]) assert.ok(GIVING_LABELS_ID[name], name);
  }
});

test('utang keluarga tidak dihitung sebagai kebiasaan belanja harian', () => {
  const transaction = { type: 'expense', labels: ['Family Debt'] };
  assert.equal(transactionPath(transaction)[0], 'Giving');
  assert.equal(isHabitualExpense(transaction), false);
});
