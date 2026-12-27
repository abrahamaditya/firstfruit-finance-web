import assert from 'node:assert/strict';
import test from 'node:test';
import { notificationText } from '../src/core/domain/notification-text.ts';

test('ringkasan harian hanya menyebut angka yang ada', () => {
  const body = (text) => notificationText('Ringkasan keuangan hari ini', text).body;
  assert.equal(body('Pengeluaran Rp 55.000 · Pemasukan Rp 0 · 3 transaksi hari ini'), '−Rp 55.000 · 3 transaksi');
  assert.equal(body('Pengeluaran Rp 0 · Pemasukan Rp 90.000 · 1 transaksi hari ini'), '+Rp 90.000 · 1 transaksi');
  assert.equal(
    body('Pengeluaran Rp 55.000 · Pemasukan Rp 90.000 · 4 transaksi hari ini'),
    '−Rp 55.000 · +Rp 90.000',
  );
  assert.equal(notificationText('Ringkasan keuangan hari ini', '').title, 'Ringkasan Harian');
});

test('judul lama dan baru tampil sama, teks lain tidak berubah', () => {
  const overrun = notificationText('Anggaran Makan terlampaui', 'Melebihi anggaran sebesar Rp 12500');
  assert.equal(overrun.title, 'Anggaran Makan Lewat');
  // `Intl` memisahkan "Rp" dan angkanya dengan spasi tak-putus.
  assert.equal(overrun.body.replace(/\s/g, ' '), 'Lewat Rp 12.500');
  assert.equal(notificationText('Anggaran Makan lewat batas', '').title, 'Anggaran Makan Lewat');
  assert.equal(notificationText('Internet akan ditagih', '').title, 'Internet Akan Ditagih');
  assert.deepEqual(notificationText('Bayar sekolah', 'Jatuh tempo besok'), { title: 'Bayar sekolah', body: 'Jatuh tempo besok' });
});
