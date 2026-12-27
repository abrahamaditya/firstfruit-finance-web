import type { Transaction } from './types';
import { installmentTotalPayable } from './installment-pricing';

/**
 * Cara menyimpan perubahan sebuah transaksi:
 * - `details`: jurnalnya tetap; catatan, kategori, tanggal, rincian cicilan, dan alokasi
 *   pembayaran diperbarui di tempat, sehingga berlaku di semua periode
 * - `replace`: nominal, dompet, atau jenisnya berubah, jadi dibalik lalu diposting ulang
 * - `paid`: cicilan yang sudah punya pembayaran harus tetap cicilan di kartu yang sama
 * - `receivable`: pengeluaran periode tertutup dijadikan piutang; dompet dan nominalnya tetap
 * - `closed`: jurnal di periode yang sudah ditutup tidak bisa diposting ulang
 */
export type TransactionEditMode = 'details' | 'replace' | 'paid' | 'receivable' | 'closed';

/** Ada angsuran yang dilunasi lewat pembayaran kartu, di luar angsuran awal. */
export const hasInstallmentPayments = (transaction: Transaction) =>
  (transaction.installmentPaidMonths ?? 0) > (transaction.installmentInitialPaidMonths ?? 0);

export function transactionEditMode(
  before: Transaction,
  next: Transaction,
  periodOpen: boolean,
): TransactionEditMode {
  const installment = Boolean(before.installmentTenorMonths);
  const paid = hasInstallmentPayments(before);
  const sameCard = before.type === next.type
    && before.walletId === next.walletId
    && installment === Boolean(next.installmentTenorMonths);
  const sameLinks = sameCard
    && before.toWalletId === next.toWalletId
    && before.savingId === next.savingId
    && before.settlesReceivableId === next.settlesReceivableId
    // Cicilan tidak memakai anggaran, dan anggaran periode tertutup tidak bisa dipilih lagi.
    && (installment || !periodOpen || before.budgetId === next.budgetId)
    && (before.amount === next.amount
      || (installment && (paid || !periodOpen) && sameInstallmentTotal(before, next)));
  const sameOwed = installment
    ? Boolean(before.owedAmount) === Boolean(next.owedAmount)
    : (before.owedAmount ?? 0) === (next.owedAmount ?? 0);
  if (sameLinks && sameOwed) return 'details';
  if (!periodOpen) {
    return sameLinks && next.type === 'expense' && !before.owedAmount && next.owedAmount === next.amount
      ? 'receivable'
      : 'closed';
  }
  return paid && !sameCard ? 'paid' : 'replace';
}

/**
 * Nominal cicilan lama bisa bergeser Rp1 karena aturan pembulatan berubah; yang menentukan
 * adalah totalnya. Data tanpa harga barang hanya punya total perkiraan, jadi selisih
 * pembulatannya ditoleransi.
 */
function sameInstallmentTotal(before: Transaction, next: Transaction) {
  const tolerance = before.installmentItemTotal == null ? before.installmentTenorMonths ?? 1 : 1;
  return before.installmentTenorMonths === next.installmentTenorMonths
    && (before.installmentInitialPaidMonths ?? 0) === (next.installmentInitialPaidMonths ?? 0)
    && Math.abs(installmentTotalPayable(next) - installmentTotalPayable(before)) < tolerance;
}
