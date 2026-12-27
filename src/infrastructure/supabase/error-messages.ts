// Pesan database yang bisa ditemui pengguna, dalam kalimat yang bisa ditindaklanjuti.
// Pesan yang tidak ada di sini (galat teknis) tampil sebagai "Coba lagi." dan aslinya
// masuk ke konsol, supaya kalimat Inggris tidak sampai ke layar.
export const DB_MESSAGES: Record<string, string> = {
  // Transaksi
  'Posted transaction not found': 'transaksi ini sudah diubah atau dihapus. Muat ulang halaman.',
  'Only a posted transaction in the open period can be reversed':
    'transaksi ini ada di periode yang sudah ditutup, jadi tidak bisa diubah atau dihapus.',
  'Transaction date is outside the open period': 'tanggalnya harus di dalam periode berjalan.',
  'Tanggal hanya bisa dipindah di dalam periode yang sedang berjalan': 'tanggalnya harus di dalam periode berjalan.',
  'Workspace has no open period': 'belum ada periode berjalan. Buka periode dulu.',
  'Amount must be positive': 'nominalnya harus lebih dari Rp 0.',
  'Expense requires a source wallet': 'pilih dompetnya dulu.',
  'Source wallet not found': 'dompet asal sudah diarsipkan. Pilih dompet lain.',
  'Destination wallet not found': 'dompet tujuan sudah diarsipkan. Pilih dompet lain.',
  'Source wallet is unavailable': 'dompet asal sudah diarsipkan. Pilih dompet lain.',
  'Income destination must be an asset wallet': 'pemasukan tidak bisa masuk ke kartu kredit. Pilih dompet lain.',
  'Transfer requires two distinct asset wallets unless reserving savings': 'pilih dua dompet yang berbeda.',
  'Saldo wallet tidak mencukupi': 'saldo dompetnya tidak cukup.',
  'Transaksi melampaui limit kredit': 'nominalnya melebihi sisa limit kartu.',
  'Budget does not belong to the active period': 'anggaran yang dipilih bukan milik periode berjalan.',
  'Belanja ini sudah terbayar, jadi menghapusnya membuat tagihan kartu negatif':
    'belanja ini sudah dibayar lewat tagihan kartu. Hapus dulu pembayarannya.',
  'Uang dari transaksi ini sudah terpakai, jadi menghapusnya membuat saldo dompet negatif':
    'uangnya sudah terpakai, jadi saldo dompet akan minus.',
  'Saldo dompet penampung tidak cukup untuk menutup koreksi dompet arsip':
    'dompetnya sudah diarsipkan dan saldo dompet penggantinya tidak cukup.',
  'Tidak ada dompet aktif untuk menampung koreksi saldo dompet arsip':
    'dompetnya sudah diarsipkan. Buat dompet lain dulu untuk menampung selisihnya.',

  // Kartu kredit dan cicilan
  'Credit payment requires asset source and liability destination':
    'pembayaran kartu harus dari rekening, e-wallet, atau tunai ke kartu kredit.',
  'Credit-card wallet is unavailable': 'kartu kredit tujuan sudah diarsipkan. Pilih kartu lain.',
  'Credit-card destination is unavailable': 'kartu kredit tujuan sudah diarsipkan. Pilih kartu lain.',
  'Credit-card payment is unavailable': 'pembayaran ini sudah diubah atau dihapus. Muat ulang halaman.',
  'Nominal transfer melebihi sisa tagihan periode sebelumnya': 'nominalnya melebihi sisa tagihan periode lalu.',
  'Saldo dompet asal tidak mencukupi untuk pembayaran kartu': 'saldo dompet asal tidak cukup.',
  'Installment requires a credit-card expense': 'cicilan hanya untuk pengeluaran dengan kartu kredit.',
  'Installment tenor must be between 2 and 120 months': 'cicilan harus antara 2 dan 120 bulan.',
  'Completed installments must be at least zero and lower than the tenor':
    'yang sudah dibayar harus lebih sedikit dari jumlah bulan.',
  'Monthly pricing must equal the recorded monthly amount times tenor':
    'harga barang ditambah bunga harus sama dengan cicilan per bulan × jumlah bulan.',
  'Harga, bunga, dan tenornya tidak cocok dengan cicilan per bulan yang sudah tercatat':
    'harga barang ditambah bunga harus sama dengan cicilan per bulan × jumlah bulan.',
  'Item price must be positive and total interest cannot be negative':
    'harga barang harus lebih dari Rp 0 dan bunga tidak boleh minus.',
  'Installment transaction is unavailable': 'cicilan ini sudah diubah atau dihapus. Muat ulang halaman.',
  'Total payable cannot change after installments have been allocated to card payments':
    'total cicilan tidak bisa diubah karena sudah ada pembayarannya.',
  'Tenor cicilan tidak boleh lebih pendek dari angsuran yang sudah dibayar':
    'jumlah bulannya lebih sedikit dari cicilan yang sudah dibayar.',
  'Pembayaran kartu untuk cicilan ini lebih kecil dari angsuran barunya. Ubah dulu nominal pembayarannya':
    'pembayaran kartunya lebih kecil dari cicilan baru. Ubah dulu nominal pembayaran itu.',
  'Cicilan ini sudah punya pembayaran, jadi harus tetap cicilan di kartu yang sama':
    'cicilan ini sudah pernah dibayar, jadi jenis dan kartunya tidak bisa diubah.',
  'Installment allocations exceed the credit-card payment amount':
    'cicilan yang dipilih melebihi nominal pembayaran.',
  'Selected installment is unavailable for this credit card': 'cicilan yang dipilih bukan dari kartu ini.',

  // Piutang
  'Receivable is unavailable': 'piutang yang dipilih sudah lunas atau dihapus.',
  'Open receivable not found': 'piutang ini sudah lunas atau dihapus.',
  'Payment exceeds remaining receivable or receivable is unavailable': 'nominalnya melebihi sisa piutang.',
  'Receivable expense requires a debtor name': 'isi nama yang berutang.',
  'Nama orang wajib diisi': 'isi nama yang berutang.',
  'Receivable amount must be positive': 'nominalnya harus lebih dari Rp 0.',
  'Receivable amount must be between zero and the transaction amount':
    'nominal piutang tidak boleh melebihi nominal transaksi.',
  'Receivable date is outside the open period': 'tanggalnya harus di dalam periode berjalan.',
  'Nominal piutang tidak boleh lebih kecil dari yang sudah dibayar':
    'nominalnya lebih kecil dari yang sudah dibayar.',
  'Nominal piutang ini mengikuti transaksi asalnya': 'nominalnya mengikuti transaksi asalnya. Ubah dari transaksi itu.',
  'Cannot reverse a transaction whose receivable already has payments':
    'piutangnya sudah ada pembayaran. Hapus dulu transaksi pelunasannya.',
  'Piutang ini sudah ada pembayarannya, jadi transaksinya harus tetap berkategori Receivables':
    'piutangnya sudah ada pembayaran, jadi kategorinya harus tetap Receivables.',

  // Dompet dan tabungan
  'Wallet not found': 'dompet ini sudah diarsipkan. Muat ulang halaman.',
  'Target balance cannot be negative': 'saldonya tidak boleh minus.',
  'Credit limit cannot be lower than the current outstanding balance':
    'limitnya lebih kecil dari tagihan dan cicilan yang berjalan.',
  'Previous credit-card bill cannot be negative': 'tagihan tidak boleh minus.',
  'Destination wallet is required for a non-zero wallet or active savings':
    'pilih dompet lain untuk menampung saldo dan tabungannya.',
  'Valid asset destination wallet not found': 'buat dompet lain dulu untuk menampung saldonya.',
  'Primary wallet must be an active non-credit wallet': 'dompet utama tidak bisa kartu kredit.',
  'Reserved savings exceed destination wallet balance': 'tabungannya melebihi saldo dompet tujuan.',
  'Saving goal not found': 'tabungan ini sudah dihapus. Muat ulang halaman.',
  'Saving goal must belong to the destination wallet': 'tabungan itu bukan di dompet tujuan.',
  'Saving wallet is unavailable': 'dompet tabungan ini sudah diarsipkan.',
  'Destination saving wallet is invalid': 'dompet tabungannya tidak bisa kartu kredit.',
  'Saving requires an active asset wallet': 'dompet tabungannya tidak bisa kartu kredit.',
  'Amount exceeds available wallet balance': 'nominalnya melebihi saldo yang bisa dipakai.',
  'Amount exceeds saving balance': 'nominalnya melebihi isi tabungan.',
  'Release the saving balance before moving it to another wallet':
    'tarik dulu isinya sebelum memindahkan tabungan ke dompet lain.',
  'Dana tabungan dari transfer ini sudah terpakai': 'dana tabungan dari transfer ini sudah terpakai.',

  // Periode
  'Open period not found': 'periode ini sudah ditutup. Muat ulang halaman.',
  'Periode berjalan tidak ditemukan': 'periode ini sudah ditutup. Muat ulang halaman.',
  'Periode draft berikutnya tidak valid': 'draf yang dipilih harus dimulai setelah periode ini.',
  'Periode draft tidak ditemukan': 'draf ini sudah dibuka atau dihapus. Muat ulang halaman.',
  'Draft periode tidak ditemukan': 'draf ini sudah dibuka atau dihapus. Muat ulang halaman.',
  'Draft yang sudah memiliki transaksi tidak dapat dihapus': 'draf ini sudah berisi transaksi.',
  'Sesuaikan tanggal draft karena bertumpang tindih dengan periode yang ditutup':
    'tanggalnya bertabrakan dengan periode yang sudah ditutup. Ubah tanggal drafnya.',
  'Tutup periode berjalan sebelum membuka periode ini': 'tutup dulu periode yang sedang berjalan.',

  // Split bill
  'Each split participant requires a name': 'semua peserta harus punya nama.',
  'A split bill requires at least two participants and exactly one current user': 'tambahkan minimal satu orang lain.',
  'Every finalized split item must have a positive price': 'harga tiap item harus lebih dari Rp 0.',
  'Every finalized split item requires at least one participant': 'tiap item harus dibagi ke minimal satu orang.',
  'A finalized split bill requires at least one receipt and one item': 'isi minimal satu nota dengan satu item.',

  // Akun
  'Authentication required': 'sesimu sudah habis. Masuk lagi.',
  'JWT expired': 'sesimu sudah habis. Masuk lagi.',
  'Insufficient workspace permission': 'akunmu tidak punya izin untuk ini.',
  'Workspace access denied': 'akunmu tidak punya izin untuk ini.',
};

const PATTERNS: [RegExp, (match: RegExpMatchArray) => string][] = [
  [/^Selected installment only has (\d+) payment/, (match) => `cicilan itu tinggal ${match[1]} kali lagi.`],
  [/Failed to fetch|NetworkError|Load failed|fetch failed/i, () => 'tidak ada koneksi internet.'],
];

export function dbMessage(message: string): string | null {
  if (DB_MESSAGES[message]) return DB_MESSAGES[message];
  for (const [pattern, text] of PATTERNS) {
    const match = message.match(pattern);
    if (match) return text(match);
  }
  return null;
}

export function describeDbError(context: string, message: string): string {
  const known = dbMessage(message);
  if (known) return `${context}: ${known}`;
  console.error(`${context}: ${message}`);
  return `${context}. Coba lagi.`;
}

const AUTH_MESSAGES: [RegExp, string][] = [
  [/invalid login credentials/i, 'Email atau password salah.'],
  [/email not confirmed/i, 'Emailmu belum diverifikasi. Cek kotak masuk.'],
  [/already registered|already been registered/i, 'Email ini sudah terdaftar. Masuk saja.'],
  [/different from the old password/i, 'Password baru harus berbeda dari yang lama.'],
  [/password should|weak password|weak_password/i, 'Password terlalu lemah. Pakai minimal 10 karakter dengan huruf dan angka.'],
  [/rate limit|security purposes|too many/i, 'Terlalu sering mencoba. Tunggu sebentar, lalu coba lagi.'],
  [/invalid.*email|email.*invalid|unable to validate email/i, 'Alamat emailnya tidak benar.'],
  [/signups? not allowed|signup is disabled/i, 'Pendaftaran akun baru sedang ditutup.'],
  [/session missing|session.*expired|token.*expired|link is invalid/i, 'Tautannya sudah tidak berlaku. Minta tautan baru.'],
  [/Failed to fetch|NetworkError|Load failed|fetch failed/i, 'Tidak ada koneksi internet.'],
];

export function authMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String((error as { message?: string })?.message ?? '');
  const known = AUTH_MESSAGES.find(([pattern]) => pattern.test(message));
  if (known) return known[1];
  if (message) console.error(`Masuk/daftar: ${message}`);
  return 'Gagal diproses. Coba lagi.';
}
