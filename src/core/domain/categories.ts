// ===== Taksonomi kategori transaksi (3 tingkat) =====
// Tingkat 1 = kelompok besar (untuk melihat gambaran besar di laporan),
// tingkat 2 = kategori menengah (setara pos anggaran),
// tingkat 3 = kategori spesifik (yang dicatat di transaksi, agar bisa dianalisa detail).
// Yang disimpan di transaksi tetap SATU string: label paling dalam yang dipilih.
// Relasi ke induknya dicari lewat indeks `categoryPath`.

export interface CategoryOption {
  value: string;
  label: string;
  group?: string;
}

export type CategoryTree = Record<string, Record<string, string[]>>;

export const EXPENSE_TREE: CategoryTree = {
  'Kebutuhan Pokok': {
    'Makanan & Minuman': ['Belanja Dapur', 'Makan di Luar', 'Kopi & Kafe', 'Jajan & Camilan', 'Pesan Antar Online', 'Air Galon'],
    'Rumah & Tempat Tinggal': ['Sewa / Kontrakan', 'Cicilan KPR', 'Perbaikan Rumah', 'Perabot & Perlengkapan', 'Jasa Kebersihan'],
    'Kebutuhan Harian': ['Toiletries', 'Deterjen & Pembersih', 'Gas LPG', 'Perlengkapan Bayi'],
  },
  'Tagihan & Utilitas': {
    'Listrik & Air': ['Token / Tagihan Listrik', 'Air PDAM'],
    Telekomunikasi: ['Internet Rumah', 'Pulsa & Paket Data', 'TV Kabel'],
    'Iuran Wajib': ['Iuran Lingkungan', 'Keamanan & Kebersihan', 'IPL Apartemen'],
  },
  Transportasi: {
    'Kendaraan Pribadi': ['Bensin', 'Servis & Sparepart', 'Parkir', 'Tol', 'Pajak Kendaraan', 'Cuci Kendaraan'],
    'Transportasi Umum': ['KRL & MRT', 'Bus & Angkot', 'Kereta Antarkota'],
    'Transportasi Online': ['Ojek Online', 'Taksi Online'],
    'Perjalanan Jauh': ['Tiket Pesawat', 'Penginapan', 'Oleh-oleh'],
  },
  'Hiburan & Gaya Hidup': {
    'Langganan Hiburan': ['Streaming Film', 'Streaming Musik', 'Game Online', 'Komik & Ebook'],
    Rekreasi: ['Bioskop', 'Konser & Event', 'Wisata & Tiket Masuk', 'Nongkrong'],
    Hobi: ['Peralatan Olahraga', 'Fotografi', 'Koleksi & Mainan', 'Tanaman & Hewan'],
  },
  'Digital & Produktivitas': {
    'Langganan Aplikasi': ['Cloud Storage', 'AI & Software', 'Desain & Editing', 'Email & Produktivitas'],
    Perangkat: ['Gadget & Elektronik', 'Aksesori & Kabel', 'Servis Perangkat'],
    Website: ['Domain', 'Hosting & Server'],
  },
  Kesehatan: {
    Pengobatan: ['Dokter & Konsultasi', 'Obat & Apotek', 'Rumah Sakit', 'Lab & Cek Kesehatan'],
    Perawatan: ['Gigi', 'Mata & Kacamata', 'Terapi & Fisioterapi'],
    Kebugaran: ['Gym & Membership', 'Kelas Olahraga', 'Suplemen & Vitamin'],
    'Asuransi Kesehatan': ['Iuran BPJS', 'Premi Asuransi Swasta'],
  },
  Pendidikan: {
    'Sekolah & Kuliah': ['SPP & Uang Sekolah', 'Uang Gedung', 'Buku & Alat Tulis', 'Seragam'],
    'Pengembangan Diri': ['Kursus & Sertifikasi', 'Seminar & Workshop', 'Buku & Ebook', 'Les Privat'],
  },
  'Personal & Penampilan': {
    Pakaian: ['Baju & Celana', 'Sepatu & Tas', 'Aksesori'],
    'Perawatan Diri': ['Salon & Potong Rambut', 'Skincare & Kosmetik', 'Spa & Pijat', 'Laundry'],
  },
  Keuangan: {
    'Cicilan & Utang': ['Cicilan Kartu Kredit', 'Paylater', 'Angsuran Pinjaman', 'Bayar Utang Pribadi'],
    'Biaya & Pajak': ['Biaya Admin Bank', 'Bunga & Denda', 'Pajak Penghasilan', 'Pajak Lainnya'],
    'Proteksi & Investasi': ['Premi Asuransi Jiwa', 'Setoran Investasi', 'Emas & Logam Mulia'],
    'Transfer Keluar': ['Kirim ke Keluarga', 'Biaya Tarik Tunai'],
  },
  'Sosial & Rohani': {
    Rohani: ['Perpuluhan', 'Persembahan Mingguan', 'Persembahan Syukur', 'Kegiatan Gereja'],
    Sosial: ['Donasi & Sedekah', 'Sumbangan Bencana', 'Iuran Komunitas'],
    'Keluarga & Teman': ['Hadiah & Kado', 'Kondangan & Hajatan', 'Traktir Teman', 'Uang Saku Keluarga'],
  },
  Lainnya: {
    'Tak Terduga': ['Kehilangan & Kerusakan', 'Denda & Tilang', 'Kebutuhan Darurat'],
    // Nama daun sengaja tidak "Lainnya" agar tidak bentrok dengan kelompok besar "Lainnya",
    // yang juga dipakai sebagai nilai jatuh-tempo kalau kategori tidak dipilih.
    // 'Penyesuaian Saldo' dipakai otomatis saat saldo dompet diubah manual.
    'Lain-lain': ['Belum Dikategorikan', 'Penyesuaian Saldo', 'Serba-serbi'],
  },
};

/** Kategori pemasukan yang menandai pelunasan piutang. */
export const RECEIVABLE_SETTLEMENT_CATEGORY = 'Reimbursement / Pelunasan Piutang';

export const INCOME_TREE: CategoryTree = {
  'Active Income': {
    'Salary / Gaji': [],
    'Bonus & Allowance': [],
    'Side Hustle / Freelance': [],
  },
  'Passive Income': {
    Investments: [],
  },
  'Other Income': {
    [RECEIVABLE_SETTLEMENT_CATEGORY]: [],
    'Gift / Cashflow Lain': [],
    'Persembahan Kasih': [],
  },
};

/** Taksonomi ringkas untuk pencatatan pengeluaran sehari-hari. */
export const PILLAR_EXPENSE_TREE: CategoryTree = {
  Needs: {
    Food: [],
    Housing: [],
    Utilities: [],
    Groceries: [],
    Transport: [],
    'Debt & Bills': [],
    'Personal Care': [],
    Health: [],
    'Maintenance & Services': [],
  },
  Wants: {
    'Dining Out': [],
    Entertainment: [],
    Shopping: [],
    Lifestyle: [],
  },
  Giving: {
    Offerings: ['First Fruits', 'Tithe', 'Offering'],
    // Utang keluarga yang dibayarkan adalah pemberian; utang lain dan biaya kartu tetap di
    // Needs › Debt & Bills.
    Sowing: ['Family', 'Family Debt', 'Social'],
  },
  Savings: {
    'Emergency Fund': [],
    Investments: [],
  },
  Receivables: {},
};

export const GIVING_LABELS_ID: Record<string, string> = {
  Offerings: 'Persembahan',
  Sowing: 'Taburan',
  'First Fruits': 'Buah sulung',
  Tithe: 'Persepuluhan',
  Offering: 'Persembahan',
  Family: 'Keluarga',
  'Family Debt': 'Utang keluarga',
  Social: 'Sosial',
};

export const CATEGORY_CUSTOM = '__custom__';

const toOptions = (labels: string[]): CategoryOption[] => labels.map((label) => ({ value: label, label }));

/** Pilihan tingkat 1. */
export const topCategories = (tree: CategoryTree) => toOptions(Object.keys(tree));
/** Pilihan tingkat 2 di bawah satu kelompok besar. */
export const midCategories = (tree: CategoryTree, top: string) =>
  toOptions(Object.keys(tree[top] ?? {}));
/** Pilihan tingkat 3 di bawah satu kategori menengah. */
export const leafCategories = (tree: CategoryTree, top: string, mid: string) =>
  toOptions(tree[top]?.[mid] ?? []);

// ===== Indeks pencarian jalur =====
// label (tingkat berapa pun) → [besar, menengah, spesifik?]
const buildIndex = (tree: CategoryTree) => {
  const index = new Map<string, string[]>();
  Object.entries(tree).forEach(([top, mids]) => {
    index.set(top.toLowerCase(), [top]);
    Object.entries(mids).forEach(([mid, leaves]) => {
      index.set(mid.toLowerCase(), [top, mid]);
      leaves.forEach((leaf) => index.set(leaf.toLowerCase(), [top, mid, leaf]));
    });
  });
  return index;
};
const EXPENSE_INDEX = buildIndex(EXPENSE_TREE);
const INCOME_INDEX = buildIndex(INCOME_TREE);
// Tombol "Lunas" dulu menyimpan pelunasan dengan nama di luar taksonomi, sehingga
// transaksinya tidak bisa diedit karena kategorinya dianggap kosong.
INCOME_INDEX.set('pengembalian piutang', ['Other Income', RECEIVABLE_SETTLEMENT_CATEGORY]);
const PILLAR_EXPENSE_INDEX = buildIndex(PILLAR_EXPENSE_TREE);

// Nama lama tetap diarahkan ke struktur Giving baru agar draft lokal atau data lama
// tidak kembali muncul sebagai kategori bebas setelah taksonomi database dimigrasikan.
const LEGACY_GIVING_INDEX = new Map<string, string[]>([
  ['buah sulung', ['Giving', 'Offerings', 'First Fruits']],
  ['persepuluhan', ['Giving', 'Offerings', 'Tithe']],
  ['perpuluhan', ['Giving', 'Offerings', 'Tithe']],
  ['persembahan', ['Giving', 'Offerings', 'Offering']],
  ['persembahan mingguan', ['Giving', 'Offerings', 'Offering']],
  ['persembahan syukur', ['Giving', 'Offerings', 'Offering']],
  ['taburan', ['Giving', 'Sowing', 'Social']],
  ['memberi keluarga', ['Giving', 'Sowing', 'Family']],
  ['traktir keluarga', ['Giving', 'Sowing', 'Family']],
  ['kado / hadiah', ['Giving', 'Sowing', 'Social']],
  ['hadiah & kado', ['Giving', 'Sowing', 'Social']],
  ['traktir teman', ['Giving', 'Sowing', 'Social']],
  ['kondangan & hajatan', ['Giving', 'Sowing', 'Social']],
  ['donasi & sedekah', ['Giving', 'Sowing', 'Social']],
  ['sumbangan bencana', ['Giving', 'Sowing', 'Social']],
  ['uang saku keluarga', ['Giving', 'Sowing', 'Family']],
  ['piutang', ['Receivables']],
]);

/** Jalur lengkap sebuah label. Label bebas (di luar taksonomi) berdiri sendiri. */
export function categoryPath(label: string, flow?: 'expense' | 'income'): string[] {
  const key = label?.trim().toLowerCase();
  if (!key) return [];
  if (flow === 'income') return INCOME_INDEX.get(key) ?? [label.trim()];
  if (flow === 'expense') {
    return LEGACY_GIVING_INDEX.get(key)
      ?? PILLAR_EXPENSE_INDEX.get(key)
      ?? EXPENSE_INDEX.get(key)
      ?? [label.trim()];
  }
  return LEGACY_GIVING_INDEX.get(key)
    ?? PILLAR_EXPENSE_INDEX.get(key)
    ?? EXPENSE_INDEX.get(key)
    ?? INCOME_INDEX.get(key)
    ?? [label.trim()];
}
/** Kelompok besar sebuah label — dipakai laporan untuk agregasi tingkat atas. */
export const categoryTop = (label: string) => categoryPath(label)[0] ?? label;
/** Kategori menengah sebuah label; kalau labelnya sudah tingkat 1, dirinya sendiri. */
export const categoryMid = (label: string) => {
  const path = categoryPath(label);
  return path[1] ?? path[0] ?? label;
};
/** Nama untuk ditampilkan lengkap, mis. "Kebutuhan Pokok › Makanan & Minuman › Kopi & Kafe". */
export const categoryLabel = (label: string) => categoryPath(label).join(' › ');

// Rona kapsul kategori, dipetakan dari KELOMPOK BESAR — bukan label spesifiknya. Dengan
// begitu jumlah warnanya tetap terbatas dan bisa dihafal, dan satu jalur kategori
// ("Needs › Food") tampil sebagai satu keluarga warna, bukan pelangi. Beberapa kelompok
// sengaja berbagi rona karena maknanya berdekatan di mata pengguna.
const CATEGORY_TONES: Record<string, string> = {
  'Kebutuhan Pokok': 'needs',
  Needs: 'needs',
  'Tagihan & Utilitas': 'bills',
  Transportasi: 'transport',
  'Hiburan & Gaya Hidup': 'lifestyle',
  'Personal & Penampilan': 'lifestyle',
  Wants: 'lifestyle',
  'Digital & Produktivitas': 'digital',
  Kesehatan: 'health',
  Pendidikan: 'education',
  Keuangan: 'finance',
  Receivables: 'finance',
  'Sosial & Rohani': 'giving',
  Giving: 'giving',
  Savings: 'savings',
  'Active Income': 'income',
  'Passive Income': 'income',
  'Other Income': 'income',
};

/**
 * Rona untuk sebuah label kategori, atau undefined kalau kelompoknya tidak dikenal —
 * kategori bebas bikinan pengguna dan "Lainnya" sengaja tetap netral, karena warna di
 * sini menandakan kelompok yang punya arti, bukan sekadar pembeda.
 */
export const categoryTone = (label: string): string | undefined =>
  CATEGORY_TONES[categoryTop(label)];

const knownNames = new Set([
  ...PILLAR_EXPENSE_INDEX.keys(),
  ...LEGACY_GIVING_INDEX.keys(),
  ...EXPENSE_INDEX.keys(),
  ...INCOME_INDEX.keys(),
]);
export const isKnownCategory = (label: string) => knownNames.has(label?.trim().toLowerCase());

/** Saran tempat transaksi — dipakai sebagai datalist, tetap boleh diisi bebas. */
export const MERCHANT_SUGGESTIONS = [
  'Indomaret', 'Alfamart', 'Alfamidi', 'Superindo', 'Hypermart', 'Pasar', 'Warung / kaki lima',
  'Kantin', 'Restoran', 'Kafe', 'Starbucks', 'McDonald’s', 'KFC',
  'GoFood', 'GrabFood', 'ShopeeFood', 'Gojek', 'Grab', 'Maxim',
  'Shopee', 'Tokopedia', 'Lazada', 'Blibli', 'TikTok Shop', 'Apple Store', 'Google Play',
  'SPBU Pertamina', 'Shell', 'Apotek K24', 'Kimia Farma', 'Guardian', 'Watsons',
  'Bank / ATM', 'Marketplace lain', 'Online lain',
];

/** Kategori yang muncul di data (budget / transaksi lama) tapi bukan bagian dari taksonomi. */
export const customCategories = (names: string[]): CategoryOption[] => {
  const seen = new Set<string>();
  return names
    .map((name) => name?.trim())
    .filter((name): name is string => {
      if (!name) return false;
      const key = name.toLowerCase();
      if (knownNames.has(key) || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((name) => ({ value: name, label: name, group: 'Kategori kamu' }));
};
