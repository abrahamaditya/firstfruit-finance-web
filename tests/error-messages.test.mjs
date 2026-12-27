import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { authMessage, dbMessage, describeDbError } from '../src/infrastructure/supabase/error-messages.ts';

const folder = new URL('../supabase/migrations/', import.meta.url);

/** Pesan `raise exception` dari versi terakhir tiap fungsi. */
function raisedMessages() {
  const latest = new Map();
  for (const file of readdirSync(folder).filter((name) => name.endsWith('.sql')).sort()) {
    const sql = readFileSync(new URL(file, folder), 'utf8');
    for (const part of sql.split(/create (?:or replace )?function /i).slice(1)) latest.set(part.match(/^[\w.]+/)?.[0], part);
  }
  const pattern = /raise exception\s+(?:using\s+(?:errcode\s*=\s*'[^']*',\s*)?message\s*=\s*)?'((?:[^']|'')+)'/gi;
  return new Set([...latest.values()].flatMap((body) => [...body.matchAll(pattern)].map((match) => match[1])));
}

test('pesan database berbahasa Indonesia tidak hilang jadi "Coba lagi"', () => {
  // Aturan susunan kategori hanya terlanggar oleh data rusak, bukan oleh tindakan pengguna.
  const technical = /^(Kategori (anak|induk|tanpa)|Depth kategori|Flow kategori|Workspace %)/;
  const missing = [...raisedMessages()].filter((message) =>
    /\b(tidak|sudah|harus|melebihi|melampaui|wajib|dulu|sebelum|mengikuti|terpakai|bertumpang)\b/i.test(message)
    && !technical.test(message) && !dbMessage(message));
  assert.deepEqual(missing, []);
});

test('galat teknis tidak menampilkan kalimat Inggris', (context) => {
  const log = context.mock.method(console, 'error', () => {});
  assert.equal(describeDbError('Transaksi gagal disimpan', 'relation "x" does not exist'), 'Transaksi gagal disimpan. Coba lagi.');
  assert.equal(log.mock.callCount(), 1);
  assert.equal(
    describeDbError('Transaksi gagal disimpan', 'Amount must be positive'),
    'Transaksi gagal disimpan: nominalnya harus lebih dari Rp 0.',
  );
  assert.equal(
    describeDbError('Transaksi gagal disimpan', 'Selected installment only has 3 payment(s) remaining'),
    'Transaksi gagal disimpan: cicilan itu tinggal 3 kali lagi.',
  );
});

test('pesan masuk dan daftar memakai bahasa Indonesia', (context) => {
  context.mock.method(console, 'error', () => {});
  assert.equal(authMessage(new Error('Invalid login credentials')), 'Email atau password salah.');
  assert.equal(authMessage(new Error('User already registered')), 'Email ini sudah terdaftar. Masuk saja.');
  assert.equal(authMessage(new Error('sesuatu yang tidak dikenal')), 'Gagal diproses. Coba lagi.');
});
