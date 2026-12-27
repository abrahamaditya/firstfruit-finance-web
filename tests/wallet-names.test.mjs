import assert from 'node:assert/strict';
import test from 'node:test';
import { walletShortNames } from '../src/core/wallet-branding.ts';

test('nama dompet dipendekkan selama masih bisa dibedakan', () => {
  const wallet = (id, name, bank, medium) => ({ id, name, bank, medium });
  const names = (wallets) => [...walletShortNames(wallets).values()];
  assert.deepEqual(names([
    wallet('1', 'Paspor BCA Gold', 'BCA', 'bank'),
    wallet('2', 'blu by BCA', 'blu by BCA', 'digital'),
    wallet('3', 'Kartu Kredit BCA', 'BCA', 'credit'),
    wallet('4', 'Uang Tunai', undefined, 'cash'),
  ]), ['BCA', 'blu', 'Kredit', 'Tunai']);
  assert.deepEqual(names([
    wallet('1', 'Kartu Kredit BCA', 'BCA', 'credit'),
    wallet('2', 'Kartu Kredit Mandiri', 'Mandiri', 'credit'),
  ]), ['Kredit BCA', 'Kredit Mandiri']);
});
