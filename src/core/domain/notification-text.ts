import { formatIDR } from './money';

const TITLES: Array<[RegExp, string]> = [
  [/^Ringkasan keuangan hari ini$/, 'Ringkasan Harian'],
  [/^(Anggaran .+) (?:terlampaui|lewat batas)$/, '$1 Lewat'],
  [/ akan ditagih$/, ' Akan Ditagih'],
  [/ akan berakhir$/, ' Akan Berakhir'],
];

/**
 * Teks notifikasi untuk daftar di aplikasi. Yang tersimpan ditulis server sebagai kalimat
 * panjang; di daftar cukup satu baris, dan nominal nol tidak perlu disebut.
 */
export function notificationText(title: string, body: string) {
  const summary = body.match(/^Pengeluaran Rp ([\d.]+) · Pemasukan Rp ([\d.]+) · (\d+) transaksi hari ini$/);
  const parts = summary && [
    summary[1] !== '0' && `−Rp ${summary[1]}`,
    summary[2] !== '0' && `+Rp ${summary[2]}`,
    (summary[1] === '0' || summary[2] === '0') && `${summary[3]} transaksi`,
  ].filter(Boolean);
  return {
    title: TITLES.reduce((text, [pattern, short]) => text.replace(pattern, short), title),
    body: parts
      ? parts.join(' · ')
      : body.replace(/^Melebihi anggaran sebesar Rp (\d+)$/, (_, amount) => `Lewat ${formatIDR(Number(amount))}`),
  };
}
