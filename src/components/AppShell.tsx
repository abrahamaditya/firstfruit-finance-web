'use client';

import React, {
  FormEvent,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { User as SupabaseUser } from '@supabase/supabase-js';
import { RepositoryProvider, useRepositories } from '../infrastructure/RepositoryProvider';
import {
  AuthBoundary,
  AuthProvider,
  type WorkspaceAccess,
  useAuthWorkspace,
} from '../infrastructure/supabase/AuthProvider';
import { getBrowserSupabase } from '../infrastructure/supabase/browser';
import { formatIDR, formatMoney, formatMoneyCompact } from '../core/domain/money';
import { periodProgress, transactionInPeriod } from '../core/domain/calculations';
import { installmentPaidAmount, installmentPaidTotal, installmentQuote } from '../core/domain/installment-pricing';
import { creditCardPeriod, creditCardPosition } from '../core/domain/credit-card';
import { hasInstallmentPayments } from '../core/domain/transaction-edit';
import { notificationText } from '../core/domain/notification-text';
import { withLinkedOption } from '../core/form-options';
import { BudgetPeriod, CardNetwork, Receivable as ReceivableRecord, Transaction, Wallet, WalletKind, WalletMedium } from '../core/domain/types';
import {
  CASH_ADVANCE_FEE_CATEGORY,
  CASH_ADVANCE_FEE_NOTE,
  CASH_ADVANCE_TAG,
  CREDIT_CARD_PAYMENT_TAG,
} from '../core/domain/transaction-tags';
import { walletProduct, walletProductsFor } from '../core/wallet-products';
import {
  CATEGORY_CUSTOM,
  CategoryOption,
  GIVING_LABELS_ID,
  INCOME_TREE,
  PILLAR_EXPENSE_TREE,
  RECEIVABLE_SETTLEMENT_CATEGORY,
  categoryPath,
  midCategories,
  topCategories,
  categoryTone,
} from '../core/domain/categories';
import { translate } from '../core/i18n';
import {
  DEFAULT_HOME_TOOLS,
  DEFAULT_PREFS,
  PROFILE_PLACEHOLDER_NAME,
  displayNameMetadata,
  identityFromUser,
  resolveDisplayName,
  type Preferences,
} from '../core/preferences';
import {
  Bell,
  ArrowLeft,
  Calendar,
  Card,
  Chart,
  Check,
  Chevron,
  ChevronR,
  Close,
  Copy,
  Gauge,
  Grid,
  Home,
  ListIcon,
  Lock,
  Pencil,
  Plus,
  Receivable,
  Recur,
  Settings,
  Split,
  Target,
  Transfer,
  Trash,
  ArrowUp,
  WalletIcon,
} from './ui/icons';
import HomeScreen from '../features/HomeScreen';
import WalletsScreen from '../features/WalletsScreen';
import TransactionsScreen from '../features/TransactionsScreen';
import InstallmentsScreen from '../features/InstallmentsScreen';
import SubscriptionsScreen from '../features/SubscriptionsScreen';
import BudgetScreen from '../features/BudgetScreen';
import ReceivablesScreen from '../features/ReceivablesScreen';
import SplitScreen from '../features/SplitScreen';
import PlanningScreen from '../features/PlanningScreen';
import ReportsScreen from '../features/ReportsScreen';
import CalendarScreen from '../features/CalendarScreen';
import PeriodScreen from '../features/PeriodScreen';
import ProfileScreen from '../features/ProfileScreen';
import { invalidateCollections, usePeriods } from '../application/hooks';
import { DataGate, Skeleton } from './ui/Loading';

export type Tab =
  | 'home'
  | 'wallets'
  | 'tx'
  | 'installments'
  | 'subs'
  | 'budget'
  | 'split'
  | 'piutang'
  | 'planning'
  | 'reports'
  | 'calendar'
  | 'period'
  | 'profile';
export type CreateType =
  | 'wallet'
  | 'subscription'
  | 'planning'
  | 'piutang'
  | 'budget'
  | 'periode'
  | 'orang'
  | 'transfer'
  | 'transaksi'
  | 'tabungan'
  | 'sisihkan'
  | 'ambil'
  | 'reminder';

interface CreateDescriptor {
  type: CreateType;
  isEdit: boolean;
  name?: string;
  id?: string;
  duplicate?: boolean;
  sourceSavingId?: string;
  sourceWalletId?: string;
  /** Dibuka sesudah piutangnya dihapus: kategori transaksinya baru saja berubah. */
  releasedReceivable?: boolean;
}

export type { Preferences } from '../core/preferences';

const PREFS_KEY = 'abraham.prefs';
const ACTIVE_FORM_KEY = 'firstfruit.active-form';
const FORM_DRAFT_KEY = 'firstfruit.form-draft';
const CREATE_TYPES = new Set<CreateType>([
  'wallet', 'subscription', 'planning', 'piutang', 'budget', 'periode',
  'orang', 'transfer', 'transaksi', 'tabungan', 'sisihkan', 'ambil',
  'reminder',
]);
const PERIOD_SCOPED_TABS = new Set<Tab>(['period', 'tx', 'wallets', 'budget']);

const formStorageKeys = (
  userId: string,
  workspaceId: string,
  descriptor: CreateDescriptor,
) => {
  const scope = `${userId}:${workspaceId}`;
  const form = `${descriptor.type}:${descriptor.id ?? descriptor.sourceSavingId ?? 'new'}:${descriptor.duplicate ? 'copy' : 'normal'}`;
  return {
    active: `${ACTIVE_FORM_KEY}:${scope}`,
    draft: `${FORM_DRAFT_KEY}:${scope}:${form}`,
  };
};

interface UI {
  go: (tab: Tab) => void;
  openNotif: () => void;
  openAdd: () => void;
  openTools: () => void;
  openPeriods: () => void;
  openItem: (name: string, type: CreateType, id?: string) => void;
  openCreate: (type: CreateType, isEdit?: boolean, name?: string, id?: string) => void;
  notify: (message: string) => void;
  refresh: () => void;
  /** Periode yang sedang dibaca di layar periode/transaksi/dompet/anggaran; null = periode berjalan. */
  periodId: string | null;
  viewPeriod?: BudgetPeriod;
  isArchivePeriod: boolean;
  selectPeriod: (periodId: string | null) => void;
  prefs: Preferences;
  setPref: <K extends keyof Preferences>(key: K, value: Preferences[K]) => void;
  saveProfile: (name: string, email: string) => Promise<void>;
  signOut: () => Promise<void>;
  rate: number;          // IDR per 1 USD
  rateUpdated: string;   // kapan kurs terakhir diperbarui
}

const FX_KEY = 'abraham.fx';
const FX_FALLBACK = 16000; // dipakai bila API & cache gagal

// Field nominal uang: input diberi pemisah ribuan otomatis (digit mentah disimpan di state).
const MONEY_FIELDS = new Set(['amount', 'balance', 'creditLimit', 'creditOutstanding', 'owed', 'target', 'saved', 'allocated', 'spent', 'share', 'installmentItemTotal', 'installmentInterestTotal', 'cashAdvanceFee']);
// Kapsul nominal cepat (menambah ke nilai saat ini).
const QUICK_AMOUNTS = [50_000, 100_000, 500_000, 1_000_000, 5_000_000];

/** Hook terjemahan reaktif mengikuti preferensi bahasa. */
export function useT() {
  const ui = useUI();
  return (key: string, vars?: Record<string, string | number>) => translate(ui.prefs.language, key, vars);
}

/** Format uang reaktif mengikuti preferensi mata uang + kurs live. Nilai selalu dalam IDR. */
export function useMoney() {
  const ui = useUI();
  return {
    code: ui.prefs.currency,
    rate: ui.rate,
    rateUpdated: ui.rateUpdated,
    fmt: (idr: number) => formatMoney(idr, ui.prefs.currency, ui.rate),
    fmtCompact: (idr: number) => formatMoneyCompact(idr, ui.prefs.currency, ui.rate),
    // Formatter dasar sengaja absolut karena mayoritas komponen memasang arah (+/−)
    // sendiri. Nilai hasil perhitungan seperti arus kas bebas membutuhkan minus bawaan.
    fmtSigned: (idr: number) =>
      `${idr < 0 ? '−' : ''}${formatMoney(Math.abs(idr), ui.prefs.currency, ui.rate)}`,
    fmtCompactSigned: (idr: number) =>
      `${idr < 0 ? '−' : ''}${formatMoneyCompact(Math.abs(idr), ui.prefs.currency, ui.rate)}`,
  };
}

interface FieldDefinition {
  key: string;
  label: string;
  type?: 'text' | 'number' | 'date' | 'select' | 'segmented' | 'checkbox' | 'computed' | 'installmentAllocation' | 'creditPaymentSummary';
  options?: CategoryOption[];
  optionsOf?: (form: Record<string, string>) => CategoryOption[];  // pilihan dinamis
  placeholder?: string;
  optional?: boolean;
  requiredIf?: (form: Record<string, string>) => boolean;
  suggestions?: string[];                              // datalist untuk input teks bebas
  showIf?: (form: Record<string, string>) => boolean;  // field kondisional
  labelOf?: (form: Record<string, string>) => string;  // label dinamis
  computedValue?: (form: Record<string, string>) => string;  // nilai tampilan yang dihitung otomatis
  hint?: string;
  advanced?: boolean;                                 // ditaruh di detail opsional
}

interface FormConfig {
  title: string;
  description: string;
  fields: FieldDefinition[];
  defaults: Record<string, string>;
}

interface WalletOption extends CategoryOption {
  kind: WalletKind;
  previousPeriodBill?: number;
  wallet: Wallet;
}

const walletOption = (wallet: Wallet, label = wallet.name): WalletOption => ({
  value: wallet.id,
  label,
  kind: wallet.kind,
  previousPeriodBill: wallet.previousPeriodBill,
  wallet,
});

interface SavingOption extends CategoryOption {
  walletId: string;
  balance: number;
}

interface FormSectionDefinition {
  title: string;
  keys: string[];
}

const TRANSACTION_FORM_SECTIONS: FormSectionDefinition[] = [
  { title: 'Transaksi', keys: ['txType', 'date', 'amount'] },
  { title: 'Dompet', keys: ['walletId', 'toWalletId', 'savingId'] },
  { title: 'Pembayaran Kartu', keys: ['creditPaymentSummary', 'creditPaymentInstallments'] },
  { title: 'Tarik Tunai', keys: ['cashAdvanceFee'] },
  { title: 'Cicilan', keys: [
    'isInstallment', 'installmentTenor', 'installmentPricingMode', 'installmentItemTotal',
    'installmentInterestTotal', 'installmentItemComputed', 'installmentTotalComputed',
    'installmentMonthlyComputed', 'installmentPaidMonths', 'installmentRemainingMonths',
  ] },
  {
    title: 'Kategori',
    keys: ['pillar', 'debtor', 'subCategory', 'categoryDetail', 'incomePillar', 'incomeCategory', 'receivableId'],
  },
  { title: 'Dipakai untuk Siapa', keys: ['benefitScope'] },
  { title: 'Anggaran', keys: ['includeBudget', 'budgetId'] },
  { title: 'Catatan', keys: ['note'] },
];

/** Urutan section sekaligus menentukan urutan field yang terlihat di form. */
const FORM_SECTIONS: Record<CreateType, FormSectionDefinition[]> = {
  transaksi: TRANSACTION_FORM_SECTIONS,
  transfer: TRANSACTION_FORM_SECTIONS,
  wallet: [
    { title: 'Dompet', keys: ['medium', 'bank', 'pasporVariant'] },
    { title: 'Saldo', keys: ['balance', 'creditLimit', 'creditOutstanding', 'creditAvailable'] },
    { title: 'Kartu', keys: ['cardNetwork', 'last4', 'phone'] },
  ],
  subscription: [
    { title: 'Langganan', keys: ['name', 'amount', 'cycle'] },
    { title: 'Jadwal', keys: ['nextBillingDate', 'noEndDate', 'endDate', 'reminderDaysBefore'] },
  ],
  planning: [
    { title: 'Rencana', keys: ['title', 'status'] },
    { title: 'Target', keys: ['target', 'saved', 'targetDate'] },
  ],
  piutang: [
    { title: 'Yang Berutang', keys: ['person', 'source'] },
    { title: 'Nominal dan Tanggal', keys: ['amount', 'lockedAmount', 'date'] },
  ],
  budget: [
    { title: 'Anggaran', keys: ['name'] },
    { title: 'Batas', keys: ['allocated'] },
  ],
  periode: [
    { title: 'Periode', keys: ['alias'] },
    { title: 'Tanggal', keys: ['start', 'end'] },
    { title: 'Mulai Periode', keys: ['activationMode', 'currentPeriodSummary', 'transitionConfirmed'] },
  ],
  orang: [
    { title: 'Peserta', keys: ['name'] },
    { title: 'Pembagian', keys: ['share'] },
  ],
  tabungan: [
    { title: 'Tabungan', keys: ['emoji', 'name', 'ownership'] },
    { title: 'Dompet', keys: ['walletId'] },
    { title: 'Target', keys: ['target', 'targetDate'] },
  ],
  sisihkan: [{ title: 'Sisihkan', keys: ['amount'] }],
  ambil: [{ title: 'Tarik', keys: ['amount'] }],
  reminder: [
    { title: 'Pengingat', keys: ['title', 'date'] },
    { title: 'Tambahan', keys: ['amount', 'note'] },
  ],
};

// Judul section lain hanya mengulang label isiannya, jadi cukup dibacakan pembaca layar.
const HEADED_SECTIONS = new Set(['Pembayaran Kartu', 'Tarik Tunai', 'Cicilan', 'Kategori', 'Mulai Periode']);

const groupFormFields = (type: CreateType, fields: FieldDefinition[]) => {
  const used = new Set<string>();
  const sections = FORM_SECTIONS[type].map((section) => {
    const sectionFields = section.keys
      .map((key) => fields.find((field) => field.key === key))
      .filter((field): field is FieldDefinition => Boolean(field));
    sectionFields.forEach((field) => used.add(field.key));
    return { title: section.title, fields: sectionFields };
  }).filter((section) => section.fields.length > 0);
  const remaining = fields.filter((field) => !used.has(field.key));
  if (remaining.length > 0) sections.push({ title: 'Lainnya', fields: remaining });
  return sections;
};

const fieldIsRequired = (field: FieldDefinition, form: Record<string, string> = {}) => {
  if (
    field.type === 'computed'
    || field.type === 'installmentAllocation'
    || field.type === 'creditPaymentSummary'
  ) return false;
  if (field.requiredIf?.(form)) return true;
  if (field.optional) return false;
  if (field.type === 'select' || field.type === 'segmented') return true;
  if (MONEY_FIELDS.has(field.key)) {
    return !['creditLimit', 'target', 'owed'].includes(field.key);
  }
  return ![
    'bank', 'last4', 'creditLimit', 'endDate', 'targetDate',
    'emoji', 'target', 'owed',
  ].includes(field.key);
};

/** Field yang nilainya id database: tanpa label yang cocok, id-nya tidak boleh tampil. */
const ID_FIELDS = new Set(['walletId', 'toWalletId', 'savingId', 'budgetId', 'receivableId']);

const UICtx = createContext<UI | null>(null);

export const useUI = () => {
  const context = useContext(UICtx);
  if (!context) throw new Error('useUI outside provider');
  return context;
};

const mainNavigation: Array<{ tab: Tab; label: string; icon: React.ReactNode }> = [
  { tab: 'home', label: 'nav.home', icon: <Home /> },
  { tab: 'tx', label: 'nav.tx', icon: <ListIcon /> },
  { tab: 'wallets', label: 'nav.wallets', icon: <WalletIcon /> },
  { tab: 'subs', label: 'nav.subs', icon: <Recur /> },
  { tab: 'budget', label: 'nav.budget', icon: <Gauge /> },
];

const toolNavigation: Array<{ tab: Tab; label: string; icon: React.ReactNode }> = [
  { tab: 'installments', label: 'nav.installments', icon: <Card /> },
  { tab: 'split', label: 'nav.split', icon: <Split /> },
  { tab: 'piutang', label: 'nav.piutang', icon: <Receivable /> },
  { tab: 'planning', label: 'nav.planning', icon: <Target /> },
  { tab: 'reports', label: 'nav.reports', icon: <Chart /> },
  { tab: 'calendar', label: 'nav.calendar', icon: <Calendar /> },
];

// Layar yang tidak punya tombol sendiri di bilah bawah — diwakili tombol "Lainnya".
const extraNavigation: Array<{ tab: Tab; label: string; icon: React.ReactNode }> = [
  { tab: 'profile', label: 'side.settings', icon: <Settings /> },
];
const MORE_TABS: Tab[] = [
  ...mainNavigation.map((entry) => entry.tab).filter((tab) => tab !== 'home'),
  ...toolNavigation.map((entry) => entry.tab),
  ...extraNavigation.map((entry) => entry.tab),
  // Laporan periode tidak punya tombol nav sendiri; di layar kecil jalan masuknya
  // lewat sheet "Lainnya", jadi tombol itu yang harus menyala saat berada di sana.
  'period' as Tab,
].filter((tab) => tab !== 'wallets' && tab !== 'tx');

/**
 * Fallback label periode untuk data lama/impor yang belum mempunyai `alias`: bulan + tahun,
 * mis. "Juli 2026". Nama periode yang ditulis pengguna selalu diprioritaskan di UI.
 * Periode yang melintasi bulan disebut sebagai rentang, karena satu nama bulan saja
 * akan menyesatkan.
 */
const periodShortLabel = (period: { start: string; end: string }, locale: string) => {
  const start = new Date(period.start);
  const end = new Date(period.end);
  return start.getFullYear() === end.getFullYear() && start.getMonth() === end.getMonth()
    ? start.toLocaleDateString(locale, { month: 'long', year: 'numeric' })
    : `${start.toLocaleDateString(locale, { month: 'short' })} – ${end.toLocaleDateString(locale, { month: 'short', year: 'numeric' })}`;
};


/**
 * Pintasan yang boleh dipasang pengguna di deret aksi beranda. Dua jenis dalam satu daftar:
 * `create` membuka form, `tab` pindah layar. Digabung supaya hanya ada SATU permukaan
 * pintasan yang perlu diatur — sebelumnya deret aksi tetap dan grid alat yang bisa diatur
 * saling tumpang tindih (Split & Anggaran muncul di keduanya).
 * Bagian navigasinya diturunkan dari definisi sidebar, jadi label & ikonnya mustahil beda.
 * 'home' dibuang (sudah di sana), 'profile' juga (pengaturan, bukan alat keuangan).
 */
export interface HomeShortcut {
  id: string;
  label: string;
  icon: React.ReactNode;
  tab?: Tab;
  create?: CreateType;
}
export const HOME_SHORTCUTS: HomeShortcut[] = [
  { id: 'log', label: 'home.log', icon: <Plus />, create: 'transaksi' },
  { id: 'transfer', label: 'home.transfer', icon: <Transfer />, create: 'transfer' },
  ...[
    ...mainNavigation.filter((entry) => entry.tab !== 'home'),
    ...toolNavigation,
    ...extraNavigation.filter((entry) => entry.tab !== 'profile'),
  ].map((entry) => ({ id: entry.tab as string, ...entry })),
];

const toDateInput = (value?: string | null) =>
  value ? new Date(value).toISOString().slice(0, 10) : '';
const toIso = (value: string) => new Date(`${value}T12:00:00`).toISOString();
const toNumber = (value?: string) => Number((value || '0').replace(/[^\d.-]/g, '')) || 0;
const quoteForInstallmentForm = (form: Record<string, string>) => {
  const mode = form.installmentPricingMode === 'item_total' ? 'item_total' : 'monthly';
  return installmentQuote(
    mode,
    toNumber(form.installmentTenor),
    toNumber(mode === 'item_total' ? form.installmentItemTotal : form.amount),
    toNumber(form.installmentInterestTotal),
    form.isInstallment === 'yes' ? toNumber(form.installmentPaidMonths) : 0,
  );
};

/** Pecah opsi jadi rentetan berurutan per grup agar bisa dirender sebagai <optgroup>. */
const groupOptions = (options: CategoryOption[] = []): Array<[string | undefined, CategoryOption[]]> =>
  options.reduce<Array<[string | undefined, CategoryOption[]]>>((runs, option) => {
    const last = runs.at(-1);
    if (last && last[0] === option.group) last[1].push(option);
    else runs.push([option.group, [option]]);
    return runs;
  }, []);

interface NotifEntry {
  id: string;
  title: string;
  body: string;
  when: string;
  tone: 'r' | 'e';            // r = mendesak/biaya, e = informasi
  icon: React.ReactNode;
}
const EXPENSE_PILLAR_OPTIONS: CategoryOption[] = [
  { value: 'Needs', label: 'Needs (kebutuhan)' },
  { value: 'Wants', label: 'Wants (keinginan)' },
  { value: 'Giving', label: 'Giving (pemberian)' },
  { value: 'Savings', label: 'Savings (tabungan)' },
  { value: 'Receivables', label: 'Receivables (piutang)' },
];

const givingCategoryIsComplete = (form: Record<string, string>) =>
  (PILLAR_EXPENSE_TREE.Giving[form.subCategory] ?? []).includes(form.categoryDetail);

const CATEGORY_KEYS = { l1: 'catL1', l2: 'catL2', l3: 'catL3', custom: 'catCustom' } as const;

/** Isi ulang tiga tingkat pemilih kategori dari satu label tersimpan. */
const spreadCategory = (label?: string, txType?: string) => {
  const path = label
    ? categoryPath(label, txType === 'income' ? 'income' : txType === 'expense' ? 'expense' : undefined)
    : [];
  if (path.length <= 1) {
    // Kategori bebas (di luar taksonomi) tetap bisa diedit lewat opsi "kategori lain".
    return path.length === 1
      ? {
          category: path[0],
          pillar: ['Needs', 'Wants', 'Giving', 'Savings', 'Receivables'].includes(path[0]) ? path[0] : '',
          subCategory: '',
          categoryDetail: '',
          incomeCategory: ['Needs', 'Wants', 'Giving', 'Savings', 'Receivables'].includes(path[0]) ? '' : path[0],
          incomePillar: '',
          catL1: CATEGORY_CUSTOM,
          catL2: '',
          catL3: '',
          catCustom: path[0],
        }
      : null;
  }
  return {
    category: label ?? '',
    pillar: ['Needs', 'Wants', 'Giving', 'Savings', 'Receivables'].includes(path[0]) ? path[0] : '',
    subCategory: ['Needs', 'Wants', 'Giving', 'Savings', 'Receivables'].includes(path[0]) ? path[1] ?? '' : '',
    categoryDetail: ['Needs', 'Wants', 'Giving', 'Savings', 'Receivables'].includes(path[0])
      ? path[2] ?? (path[0] === 'Giving' || path[1] === 'Social' ? '' : 'none')
      : '',
    incomePillar: txType === 'income' ? path[0] ?? '' : '',
    incomeCategory: txType === 'income'
      ? path[1] ?? ''
      : '',
    catL1: path[0],
    catL2: path[1] ?? '',
    catL3: path[2] ?? '',
    catCustom: '',
  };
};

/** Perubahan satu field kadang membatalkan pilihan di bawahnya. */
const applyFieldChange = (form: Record<string, string>, key: string, value: string) => {
  const cleared = {
    category: '',
    pillar: '',
    subCategory: '',
    categoryDetail: '',
    incomeCategory: '',
    incomePillar: '',
    receivableId: '',
    debtor: '',
    catL1: '',
    catL2: '',
    catL3: '',
    catCustom: '',
    includeBudget: 'no',
    budgetId: '',
    isInstallment: 'no',
    installmentTenor: '',
    installmentPaidMonths: '',
    installmentPricingMode: 'monthly',
    installmentItemTotal: '',
    installmentInterestTotal: '0',
  };
  if (key === 'txType' && value !== form.txType) {
    return {
      ...form,
      ...cleared,
      txType: value,
      recipient: '',
      owed: '',
      nature: 'fixed',
      payer: '',
      incomeNature: 'fixed',
    };
  }
  if (key === 'pillar') {
    return {
      ...form,
      pillar: value,
      subCategory: '',
      categoryDetail: '',
      debtor: value === 'Receivables' ? form.debtor : '',
      // Piutang adalah perpindahan aset yang diharapkan kembali, bukan konsumsi.
      // Nilai default tetap dijaga untuk kategori lain ketika pengguna berpindah lagi.
      benefitScope: value === 'Giving' ? 'other' : form.benefitScope === 'other' ? 'self' : form.benefitScope,
    };
  }
  if (key === 'subCategory') {
    return { ...form, subCategory: value, categoryDetail: '' };
  }
  if (key === 'incomePillar') {
    return { ...form, incomePillar: value, incomeCategory: '', receivableId: '' };
  }
  if (key === 'incomeCategory') {
    return {
      ...form,
      incomeCategory: value,
      receivableId: value === RECEIVABLE_SETTLEMENT_CATEGORY ? form.receivableId : '',
    };
  }
  if (key === 'includeBudget') {
    return { ...form, includeBudget: value, budgetId: value === 'yes' ? form.budgetId : '' };
  }
  if (key === 'isInstallment') {
    return {
      ...form,
      isInstallment: value,
      installmentTenor: value === 'yes' ? form.installmentTenor : '',
      installmentPaidMonths: value === 'yes' ? form.installmentPaidMonths : '',
      installmentPricingMode: value === 'yes' ? form.installmentPricingMode || 'monthly' : 'monthly',
      installmentItemTotal: value === 'yes' ? form.installmentItemTotal : '',
      installmentInterestTotal: value === 'yes' ? form.installmentInterestTotal || '0' : '0',
    };
  }
  if (key === 'toWalletId') {
    return { ...form, toWalletId: value, savingId: value === form.walletId ? '' : 'none' };
  }
  if (key === 'medium') {
    return {
      ...form,
      medium: value,
      bank: '',
      cardNetwork: '',
      last4: '',
      phone: '',
      creditLimit: '',
      pasporVariant: '',
    };
  }
  if (key === 'bank') {
    return { ...form, bank: value, pasporVariant: '' };
  }
  if (key === CATEGORY_KEYS.l1) return { ...form, catL1: value, catL2: '', catL3: '', catCustom: '' };
  if (key === CATEGORY_KEYS.l2) return { ...form, catL2: value, catL3: '' };
  return { ...form, [key]: value };
};

function Inner({ initialPreferences }: { initialPreferences?: Preferences }) {
  const repos = useRepositories();
  const auth = useAuthWorkspace();
  // Kerangka aplikasi tidak ikut di-remount saat data berubah — daftar periodenya
  // disegarkan lewat dataVersion, sama seperti layar yang di-remount lewat key.
  const [dataVersion, setDataVersion] = useState(0);
  // Data berubah: fetch yang dimulai sebelum perubahan diambil ulang, lalu semua layar
  // dimuat ulang sebagai satu gelombang sehingga angka tidak berganti bertahap.
  const bumpData = useCallback(() => {
    invalidateCollections(repos);
    setDataVersion((version) => version + 1);
  }, [repos]);
  const { periods, active: activePeriod } = usePeriods(dataVersion);
  const [tab, setTab] = useState<Tab>('home');
  const [tabHistory, setTabHistory] = useState<Tab[]>([]);
  const [sheet, setSheet] = useState<null | 'notif' | 'item' | 'create' | 'more' | 'tools' | 'period'>(null);
  const [periodId, setPeriodId] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<NotifEntry[]>([]);
  const [readNotifs, setReadNotifs] = useState<string[]>([]);
  const [item, setItem] = useState<{ name: string; type: CreateType; id?: string }>({
    name: '',
    type: 'wallet',
  });
  const [confirmingRemoval, setConfirmingRemoval] = useState(false);
  const [removing, setRemoving] = useState(false);
  const itemPeriod = item.type === 'periode'
    ? periods.find((period) => period.id === item.id)
    : undefined;
  const viewPeriod = periods.find((period) => period.id === periodId) ?? activePeriod;
  const isArchivePeriod = viewPeriod?.status === 'closed';
  const transactionIsInActivePeriod = (transaction: Transaction) =>
    Boolean(activePeriod) && transactionInPeriod(transaction, activePeriod!);
  const [create, setCreate] = useState<CreateDescriptor>({ type: 'wallet', isEdit: false });
  const [form, setForm] = useState<Record<string, string>>({});
  const [formLoad, setFormLoad] = useState<'loading' | 'ready' | 'error'>('ready');
  const [creditPaymentInstallments, setCreditPaymentInstallments] = useState<Record<string, number>>({});
  const [originalCreditPaymentInstallments, setOriginalCreditPaymentInstallments] = useState<Record<string, number>>({});
  const selectedCreditCardRef = useRef('');
  const [transactionOptions, setTransactionOptions] = useState<Transaction[]>([]);
  const [transactionsLoaded, setTransactionsLoaded] = useState(false);
  const [installmentOptions, setInstallmentOptions] = useState<Transaction[]>([]);
  const [installmentsLoaded, setInstallmentsLoaded] = useState(false);
  const [formDraftReady, setFormDraftReady] = useState(false);
  // Sisa limit di form memakai rumus dan periode acuan yang sama dengan Beranda dan Dompet.
  const cardPeriod = creditCardPeriod(periods, activePeriod);
  const cardPositionFor = (wallet: Wallet) => creditCardPosition(
    wallet,
    cardPeriod ? transactionOptions.filter((transaction) => transactionInPeriod(transaction, cardPeriod)) : [],
    installmentOptions,
    cardPeriod,
  );
  const [activeWalletOptions, setActiveWalletOptions] = useState<WalletOption[]>([]);
  // Dompet arsip hanya ikut selama transaksi yang memakainya sedang diedit.
  const [linkedWallets, setLinkedWallets] = useState<WalletOption[]>([]);
  const walletOptions = useMemo(
    () => (linkedWallets.length > 0 ? [...activeWalletOptions, ...linkedWallets] : activeWalletOptions),
    [activeWalletOptions, linkedWallets],
  );
  const [walletsLoaded, setWalletsLoaded] = useState(false);
  const [debitWalletOptions, setDebitWalletOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [savingOptions, setSavingOptions] = useState<SavingOption[]>([]);
  const [savingsLoaded, setSavingsLoaded] = useState(false);
  const [budgetOptions, setBudgetOptions] = useState<CategoryOption[]>([]);
  const [periodBudgetTemplates, setPeriodBudgetTemplates] = useState<Array<{
    id: string; category: string; allocated: number;
  }>>([]);
  const [periodBudgetSource, setPeriodBudgetSource] = useState('');
  const [periodCopyBudgetIds, setPeriodCopyBudgetIds] = useState<string[]>([]);
  const [receivableOptions, setReceivableOptions] = useState<CategoryOption[]>([]);
  const [receivableRecords, setReceivableRecords] = useState<ReceivableRecord[]>([]);
  // Transaksi yang sedang diedit beserta label entitas yang ditautnya. Piutang lunas dan
  // dompet arsip tidak ada di daftar pilihan, tetapi tetap harus terbaca di form edit.
  const [editingTransaction, setEditingTransaction] = useState<Transaction | null>(null);
  const [linkedOptions, setLinkedOptions] = useState<Record<string, CategoryOption>>({});
  const [noteSuggestions, setNoteSuggestions] = useState<string[]>([]);
  const [debtorSuggestions, setDebtorSuggestions] = useState<string[]>([]);
  const [openSuggest, setOpenSuggest] = useState<string | null>(null);
  const [showTransactionDetails, setShowTransactionDetails] = useState(false);
  const [toast, setToast] = useState('');
  const [saving, setSaving] = useState(false);
  const [prefs, setPrefs] = useState<Preferences>(() => initialPreferences ?? ({
    ...DEFAULT_PREFS,
    ...(auth.user ? identityFromUser(auth.user) : {}),
  }));
  const [prefsLoaded, setPrefsLoaded] = useState(Boolean(initialPreferences));
  const [rate, setRate] = useState(FX_FALLBACK);
  const [rateUpdated, setRateUpdated] = useState('');
  const appRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const formScrollRef = useRef<HTMLDivElement>(null);

  // Semua layar memakai viewport yang sama, sehingga posisi gulir layar sebelumnya
  // harus dibersihkan saat menu berganti. Layout effect mencegah layar baru sempat
  // terlihat pada posisi lama, terutama ketika navigasi lewat bilah bawah mobile.
  useLayoutEffect(() => {
    if (viewportRef.current) viewportRef.current.scrollTop = 0;
  }, [tab]);

  /**
   * Dropdown ditutup oleh satu sentuhan/klik di luar pembungkusnya.
   *
   * Sengaja `pointerdown` di document, bukan blur: menyeret scrollbar atau menggulir
   * daftar membuat elemen kehilangan fokus tanpa berpindah ke elemen lain, sehingga
   * penutupan berbasis blur ikut menutup daftar setiap kali pengguna mencoba menggulir.
   * Pemilihan opsi sendiri cukup mengandalkan event `click` bawaan — peramban tidak
   * memunculkan click ketika jari dipakai menggulir, jadi tidak perlu deteksi geser sendiri.
   */
  useEffect(() => {
    if (!openSuggest) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest('[data-dropdown-open="true"]')) return;
      setOpenSuggest(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [openSuggest]);

  // Daftar opsi berada di dalam alur scroll form (bukan overlay yang bisa tertutup
  // footer). Setelah daftar dirender, geser secukupnya agar trigger dan daftar yang
  // baru dibuka masuk ke viewport form. `nearest` menjaga posisi form tetap stabil
  // bila dropdown memang sudah terlihat seluruhnya.
  useLayoutEffect(() => {
    if (!openSuggest || sheet !== 'create') return;
    const frame = window.requestAnimationFrame(() => {
      const dropdown = Array.from(
        formScrollRef.current?.querySelectorAll<HTMLElement>('[data-dropdown-key]') ?? [],
      ).find((element) => element.dataset.dropdownKey === openSuggest);
      dropdown?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [openSuggest, sheet]);

  // Sheet tetap terpasang ketika ditutup agar animasinya halus. Karena itu browser
  // juga mempertahankan posisi scroll dan fokus terakhirnya. Setiap pembukaan harus
  // dimulai sebagai panel baru: tanpa field aktif dan dari bagian paling atas.
  useLayoutEffect(() => {
    if (!sheet) return;
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setOpenSuggest(null);
    const openSheet = appRef.current?.querySelector<HTMLElement>('.sheet.show');
    openSheet?.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    if (sheet === 'create') {
      formScrollRef.current?.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    }
  }, [create, sheet]);

  // Preferensi dan identitas selalu dimuat dari akun/workspace Supabase aktif.
  useEffect(() => {
    if (!auth.user || !auth.workspaceId) return;
    let active = true;
    const user = auth.user;
    const workspaceId = auth.workspaceId;
    const sessionIdentity = identityFromUser(user);
    setPrefsLoaded(false);
    const supabase = getBrowserSupabase();
    void Promise.all([
      supabase.from('profiles').select('display_name').eq('user_id', user.id).maybeSingle(),
      supabase.from('user_workspace_preferences').select('*')
        .eq('user_id', user.id).eq('workspace_id', workspaceId).maybeSingle(),
    ]).then(([profileResult, preferenceResult]) => {
      if (!active) return;
      if (profileResult.error) {
        console.error('Gagal memuat profil Supabase', profileResult.error);
      }
      if (preferenceResult.error) {
        console.error('Gagal memuat preferensi Supabase', preferenceResult.error);
      }
      const row = preferenceResult.data;
      const tools = Array.isArray(row?.home_tools)
        ? row.home_tools.filter((id: string) => HOME_SHORTCUTS.some((entry) => entry.id === id))
        : DEFAULT_HOME_TOOLS;
      const walletOrder = Array.isArray(row?.wallet_order)
        ? row.wallet_order.filter((id: unknown): id is string => typeof id === 'string')
        : DEFAULT_PREFS.walletOrder;
      const storedName = profileResult.data?.display_name?.trim() ?? '';
      const resolvedName = resolveDisplayName(user, storedName);
      setPrefs({
        theme: row?.theme === 'light' ? 'light' : DEFAULT_PREFS.theme,
        language: row?.language === 'EN' ? 'EN' : DEFAULT_PREFS.language,
        currency: row?.display_currency === 'USD' ? 'USD' : DEFAULT_PREFS.currency,
        notifications: row?.notifications_enabled ?? DEFAULT_PREFS.notifications,
        hideHomeAmounts: row?.hide_home_amounts ?? DEFAULT_PREFS.hideHomeAmounts,
        name: resolvedName,
        email: sessionIdentity.email,
        defaultWalletId: row?.default_wallet_id ?? DEFAULT_PREFS.defaultWalletId,
        homeTools: tools,
        walletOrder,
      });
      // Akun lama mungkin sudah terlanjur dibootstrap dengan nama placeholder.
      // Simpan nama autentik agar reload berikutnya memakai satu sumber yang konsisten.
      if (
        !profileResult.error
        && storedName === PROFILE_PLACEHOLDER_NAME
        && resolvedName !== PROFILE_PLACEHOLDER_NAME
      ) {
        void supabase.from('profiles')
          .update({ display_name: resolvedName })
          .eq('user_id', user.id)
          .then(({ error }) => {
            if (error) console.error('Gagal menyelaraskan nama profil Supabase', error);
          });
      }
      const currentMetadata = user.user_metadata;
      if (
        resolvedName !== PROFILE_PLACEHOLDER_NAME
        && (
          currentMetadata.display_name !== resolvedName
          || currentMetadata.full_name !== resolvedName
          || currentMetadata.name !== resolvedName
        )
      ) {
        void supabase.auth.updateUser({ data: displayNameMetadata(resolvedName) })
          .then(({ error }) => {
            if (error) console.error('Gagal menyelaraskan metadata nama Auth', error);
          });
      }
    }).catch((error) => {
      console.error('Gagal memuat preferensi Supabase', error);
    }).finally(() => {
      if (active) setPrefsLoaded(true);
    });
    return () => { active = false; };
  }, [auth.user, auth.workspaceId]);

  // Terapkan tema secara langsung dan sinkronkan preferensi workspace secara debounced.
  useEffect(() => {
    if (!prefsLoaded || !auth.user || !auth.workspaceId) return;
    document.documentElement.dataset.theme = prefs.theme;
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ theme: prefs.theme }));
    } catch {
      /* storage penuh / diblokir — abaikan */
    }
    const timer = window.setTimeout(() => {
      void getBrowserSupabase().from('user_workspace_preferences').upsert({
        user_id: auth.user!.id,
        workspace_id: auth.workspaceId!,
        language: prefs.language,
        display_currency: prefs.currency,
        theme: prefs.theme,
        default_wallet_id: prefs.defaultWalletId || null,
        hide_home_amounts: prefs.hideHomeAmounts,
        notifications_enabled: prefs.notifications,
        home_tools: prefs.homeTools,
        wallet_order: prefs.walletOrder,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_id,workspace_id' }).then(({ error }) => {
        if (error) console.error('Gagal menyimpan preferensi Supabase', error);
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [auth.user, auth.workspaceId, prefs, prefsLoaded]);

  // Memasang pintasan menambahkannya di akhir daftar, jadi urutan grid beranda mengikuti
  // urutan pemasangan — pengguna dapat kendali urutan tanpa perlu antarmuka geser.
  const toggleHomeTool = (id: string) =>
    setPrefs((current) => ({
      ...current,
      homeTools: current.homeTools.includes(id)
        ? current.homeTools.filter((entry) => entry !== id)
        : [...current.homeTools, id],
    }));

  const setPref = useCallback(
    <K extends keyof Preferences>(key: K, value: Preferences[K]) =>
      setPrefs((current) => ({ ...current, [key]: value })),
    [],
  );

  // Kurs USD↔IDR: pakai cache dulu (offline-friendly), lalu tarik kurs live harian.
  useEffect(() => {
    try {
      const cached = JSON.parse(localStorage.getItem(FX_KEY) || '{}');
      if (cached.idrPerUsd) { setRate(cached.idrPerUsd); setRateUpdated(cached.at || ''); }
    } catch {
      /* abaikan */
    }
    fetch('https://open.er-api.com/v6/latest/USD')
      .then((response) => response.json())
      .then((data) => {
        const idrPerUsd = data?.rates?.IDR;
        if (typeof idrPerUsd === 'number' && idrPerUsd > 0) {
          const at = data.time_last_update_utc || new Date().toISOString();
          setRate(idrPerUsd);
          setRateUpdated(at);
          try { localStorage.setItem(FX_KEY, JSON.stringify({ idrPerUsd, at })); } catch { /* abaikan */ }
        }
      })
      .catch(() => { /* offline: pakai cache/fallback */ });
  }, []);

  const notify = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(''), 2600);
  }, []);

  // Terjemahan lokal (context belum tersedia di dalam provider ini).
  const t = useCallback(
    (key: string, vars?: Record<string, string | number>) => translate(prefs.language, key, vars),
    [prefs.language],
  );

  // Tampilkan digit mentah dengan pemisah ribuan (id-ID → titik, en-US → koma).
  const numLocale = prefs.language === 'EN' ? 'en-US' : 'id-ID';
  const groupThousands = (raw: string) => {
    const digits = (raw || '').replace(/\D/g, '');
    return digits ? Number(digits).toLocaleString(numLocale) : '';
  };

  // Tombol periode punya tiga keadaan, bukan dua: tidak ada periode sama sekali berbeda
  // dari "ada, tapi semuanya sudah ditutup" — yang kedua butuh periode baru dibuka,
  // bukan periode pertama dibuat, jadi keduanya tidak boleh berbagi satu kalimat.
  const periodEmptyLabel = t(periods.length === 0 ? 'side.periodEmpty' : 'side.periodAllClosed');
  const periodLabel = viewPeriod
    ? viewPeriod.alias?.trim() || periodShortLabel(viewPeriod, numLocale)
    : periodEmptyLabel;

  // Isi kartu periode di dasar sidebar. Dikumpulkan di satu tempat, bukan dihitung di
  // dalam JSX, supaya urutan keadaannya (belum mulai → lewat tanggal → hari terakhir →
  // hitungan biasa) terbaca sebagai satu keputusan.
  const periodCard = (() => {
    if (!viewPeriod) return null;
    const { fraction, daysLeft, notStarted, overdue } = periodProgress(viewPeriod);
    const isClosed = viewPeriod.status === 'closed';
    const day = { day: 'numeric', month: 'short' } as const;
    return {
      // Nama yang ditulis pengguna adalah yang paling dikenalinya. Alias kosong (data
      // lama / hasil impor) jatuh kembali ke bulan+tahun dari tanggalnya.
      name: viewPeriod.alias?.trim() || periodShortLabel(viewPeriod, numLocale),
      range: `${new Date(viewPeriod.start).toLocaleDateString(numLocale, day)} – ${new Date(viewPeriod.end).toLocaleDateString(numLocale, day)}`,
      status: viewPeriod.status === 'draft'
        ? t('planning.draft')
        : t(isClosed ? 'closing.statusClosed' : 'closing.statusActive'),
      draft: viewPeriod.status === 'draft',
      overdue: !isClosed && overdue,
      progress: isClosed ? 1 : fraction,
      // daysLeft sudah termasuk hari ini, jadi 1 berarti hari terakhir — bukan besok.
      remaining: isClosed
        ? 'Arsip'
        : notStarted
        ? t('side.periodNotStarted')
        : overdue
          ? t('side.periodOverdue')
          : daysLeft === 1
            ? t('side.periodLastDay')
            : t('side.periodDaysLeft', { n: daysLeft }),
    };
  })();

  const clearCurrentFormDraft = useCallback(() => {
    if (!auth.user || !auth.workspaceId) return;
    const keys = formStorageKeys(auth.user.id, auth.workspaceId, create);
    try {
      sessionStorage.removeItem(keys.active);
      sessionStorage.removeItem(keys.draft);
    } catch {
      /* sessionStorage diblokir — state React tetap menjadi fallback. */
    }
    setFormDraftReady(false);
  }, [auth.user, auth.workspaceId, create]);

  const go = useCallback((next: Tab) => {
    if (sheet === 'create') clearCurrentFormDraft();
    if (
      (viewPeriod?.status === 'draft' && next !== 'period')
      || (isArchivePeriod && !PERIOD_SCOPED_TABS.has(next))
    ) {
      setPeriodId(null);
    }
    if (next === tab) {
      setSheet(null);
      return;
    }
    setTabHistory((history) => [...history, tab].slice(-12));
    setTab(next);
    setSheet(null);
  }, [clearCurrentFormDraft, isArchivePeriod, sheet, tab, viewPeriod?.status]);

  const goBack = useCallback(() => {
    if (sheet === 'create') clearCurrentFormDraft();
    setTabHistory((history) => {
      const previous = history.at(-1) ?? 'home';
      if (
        (viewPeriod?.status === 'draft' && previous !== 'period')
        || (isArchivePeriod && !PERIOD_SCOPED_TABS.has(previous))
      ) {
        setPeriodId(null);
      }
      setTab(previous);
      return history.slice(0, -1);
    });
    setSheet(null);
  }, [clearCurrentFormDraft, isArchivePeriod, sheet, viewPeriod?.status]);

  const openCreate = useCallback(
    (type: CreateType, isEdit = false, name?: string, id?: string, releasedReceivable = false) => {
      if (isArchivePeriod && ['transaksi', 'transfer', 'budget'].includes(type)) {
        notify(`${viewPeriod?.alias ?? 'Periode arsip'} hanya dapat dilihat`);
        return;
      }
      const showForm = (nextType: CreateType) => {
        setFormDraftReady(false);
        setFormLoad(nextType === type && id ? 'loading' : 'ready');
        setShowTransactionDetails(isEdit && (nextType === 'transaksi' || nextType === 'transfer'));
        if (nextType === 'periode' && !isEdit) {
          setPeriodCopyBudgetIds(periodBudgetTemplates.map((budget) => budget.id));
        }
        setCreate({
          type: nextType,
          isEdit: nextType === type ? isEdit : false,
          name: nextType === type ? name : undefined,
          id: nextType === type ? id : undefined,
          duplicate: nextType === type && !isEdit && Boolean(id),
          releasedReceivable,
        });
        setSheet('create');
      };

      if (
        !isEdit && (type === 'transaksi' || type === 'transfer')
        && walletsLoaded && activeWalletOptions.length === 0
      ) {
        notify('Buat dompet dulu sebelum mencatat transaksi');
        showForm('wallet');
        return;
      }
      showForm(type);
    },
    [activeWalletOptions, isArchivePeriod, notify, periodBudgetTemplates, viewPeriod?.alias, walletsLoaded],
  );

  const openSavingTransfer = useCallback((savingId: string, savingName: string) => {
    const saving = savingOptions.find((entry) => entry.value === savingId);
    if (!saving) {
      notify('Tabungan tidak tersedia');
      return;
    }
    setFormDraftReady(false);
    setFormLoad('ready');
    setShowTransactionDetails(false);
    setCreate({
      type: 'transfer',
      isEdit: false,
      name: savingName,
      sourceSavingId: saving.value,
      sourceWalletId: saving.walletId,
    });
    setSheet('create');
  }, [notify, savingOptions]);

  // Memilih periode selalu berujung di layar laporannya — itu satu-satunya alasan
  // daftar periode dibuka, jadi tidak ada langkah "pilih lalu tekan lihat".
  const selectPeriod = useCallback((next: string | null) => {
    setPeriodId(next);
    if (next) go('period');
  }, [go]);

  const ui: UI = {
    go,
    openNotif: () => setSheet('notif'),
    openAdd: () => isArchivePeriod
      ? notify(`${viewPeriod?.alias ?? 'Periode arsip'} hanya dapat dilihat`)
      : openCreate('transaksi'),
    openTools: () => setSheet('tools'),
    openPeriods: () => setSheet('period'),
    openItem: (name, type, id) => {
      setItem({ name, type, id });
      setConfirmingRemoval(false);
      setSheet('item');
    },
    openCreate,
    notify,
    refresh: bumpData,
    periodId,
    viewPeriod,
    isArchivePeriod,
    selectPeriod,
    prefs,
    setPref,
    saveProfile: async (name, email) => {
      const supabase = getBrowserSupabase();
      const displayName = name.trim() || 'Tanpa nama';
      const nextEmail = email.trim();
      const emailChanged = Boolean(
        nextEmail
        && nextEmail.toLowerCase() !== auth.user?.email?.toLowerCase(),
      );

      // Supabase Auth menyimpan display name di user_metadata (raw_user_meta_data
      // pada auth.users), bukan sebagai kolom top-level yang dapat diedit client.
      const { data: authData, error: authError } = await supabase.auth.updateUser({
        data: displayNameMetadata(displayName),
        ...(emailChanged ? { email: nextEmail } : {}),
      });
      if (authError) throw authError;
      if (
        authData.user.user_metadata.display_name !== displayName
        || authData.user.user_metadata.full_name !== displayName
        || authData.user.user_metadata.name !== displayName
      ) {
        throw new Error('Nama gagal diperbarui. Coba lagi.');
      }

      const { data: profileData, error: profileError } = await supabase
        .from('profiles')
        .update({ display_name: displayName })
        .eq('user_id', auth.user!.id)
        .select('display_name')
        .maybeSingle();
      if (profileError) throw profileError;
      if (profileData?.display_name !== displayName) {
        throw new Error('Profil gagal diperbarui. Coba lagi.');
      }

      setPrefs((current) => ({
        ...current,
        name: displayName,
        // Bila perubahan email memerlukan konfirmasi, Supabase masih mengembalikan
        // email lama sampai tautan konfirmasi disetujui.
        email: authData.user.email ?? nextEmail,
      }));
    },
    signOut: async () => {
      clearCurrentFormDraft();
      await auth.signOut();
    },
    rate,
    rateUpdated,
  };

  // Perubahan dari perangkat atau anggota workspace lain langsung menyegarkan read model.
  useEffect(() => {
    if (!auth.workspaceId) return;
    const supabase = getBrowserSupabase();
    const workspaceId = auth.workspaceId;
    let timer: number | undefined;
    const scheduleRefresh = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(bumpData, 120);
    };
    let channel = supabase.channel(`firstfruit-finance-${workspaceId}`);
    [
      'wallets',
      'transactions',
      'transaction_installments',
      'credit_payment_installment_allocations',
      'budgets',
      'budget_periods',
      'subscriptions',
      'reminders',
      'savings_goals',
      'receivables',
      'financial_plans',
    ].forEach((table) => {
      channel = channel.on('postgres_changes', {
        event: '*',
        schema: 'public',
        table,
        filter: `workspace_id=eq.${workspaceId}`,
      }, scheduleRefresh);
    });
    channel.subscribe();
    return () => {
      window.clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  }, [auth.workspaceId, bumpData]);

  const formConfig = useCallback(
    (type: CreateType): FormConfig => {
      const wallets = walletOptions.length
        ? walletOptions
        : [{ value: 'w_bca', label: 'BCA' }];
      const debitWallets = debitWalletOptions.length ? debitWalletOptions : wallets;
      const isExpense = (form: Record<string, string>) => form.txType === 'expense';
      const isIncome = (form: Record<string, string>) => form.txType === 'income';
      const isTransfer = (form: Record<string, string>) => form.txType === 'transfer';
      const isCreditPayment = (form: Record<string, string>) =>
        isTransfer(form)
        && walletOptions.some((wallet) => wallet.value === form.toWalletId && wallet.kind === 'credit');
      const usesCreditCard = (form: Record<string, string>) =>
        isExpense(form)
        && walletOptions.some((wallet) => wallet.value === form.walletId && wallet.kind === 'credit');
      const isCashAdvance = (form: Record<string, string>) =>
        isTransfer(form)
        && walletOptions.some((wallet) => wallet.value === form.walletId && wallet.kind === 'credit');
      const isBudgetable = (form: Record<string, string>) =>
        // Piutang akan dikembalikan, jadi tidak merealisasikan anggaran.
        (isExpense(form) && form.pillar !== 'Receivables' && !(usesCreditCard(form) && form.isInstallment === 'yes'))
        || (isTransfer(form) && Boolean(form.toWalletId) && !isCreditPayment(form) && !isCashAdvance(form));
      const defaultWalletId = prefs.defaultWalletId || '';
      const today = new Date().toISOString().slice(0, 10);
      const nextMonth = new Date();
      nextMonth.setMonth(nextMonth.getMonth() + 1);
      const nextMonthValue = nextMonth.toISOString().slice(0, 10);
      const savingsFor = (walletId?: string) =>
        savingOptions
          .filter((saving) => saving.walletId === walletId)
          .map(({ value, label }) => ({ value, label }));
      // Satu definisi dipakai dua kali: 'transaksi' dan alias 'transfer'.
      const transaksiConfig: FormConfig = {
        title: 'Transaksi',
        description: '',
        fields: [
          {
            key: 'txType',
            label: 'Jenis Transaksi',
            type: 'segmented',
            options: [
              { value: 'expense', label: '↑ Pengeluaran' },
              { value: 'income', label: '↓ Pemasukan' },
              { value: 'transfer', label: '⇄ Transfer' },
            ],
          },
          { key: 'date', label: 'Tanggal', type: 'date' },
          {
            key: 'amount', label: 'Nominal', type: 'number',
            labelOf: (f) => usesCreditCard(f) && f.isInstallment === 'yes'
              ? 'Cicilan per Bulan' : 'Nominal',
            showIf: (f) => !(usesCreditCard(f) && f.isInstallment === 'yes' && f.installmentPricingMode === 'item_total'),
          },
          {
            key: 'walletId',
            label: 'Dompet',
            labelOf: (f) => isIncome(f) ? 'Dompet Penerima' : isTransfer(f) ? 'Dompet Asal' : 'Dompet',
            type: 'select',
            options: wallets,
          },
          {
            key: 'toWalletId',
            label: 'Dompet Tujuan',
            type: 'select',
            // Tarik tunai hanya ke dompet debit; kartu ke kartu tidak didukung.
            optionsOf: (f) => isCashAdvance(f) ? debitWallets : wallets,
            showIf: isTransfer,
          },
          {
            key: 'cashAdvanceFee',
            label: 'Biaya Tarik Tunai',
            type: 'number',
            placeholder: '0 kalau gratis',
            optional: true,
            hint: 'Dicatat sebagai pengeluaran kartu. Nominal di atas menambah utang kartu.',
            showIf: (f) => isCashAdvance(f) && !create.isEdit,
          },
          {
            key: 'creditPaymentSummary',
            label: 'Tagihan Periode Lalu',
            type: 'creditPaymentSummary',
            showIf: isCreditPayment,
          },
          {
            key: 'creditPaymentInstallments',
            label: 'Cicilan yang Ikut Dibayar',
            type: 'installmentAllocation',
            hint: 'Sisa pembayaran mengurangi tagihan kartu.',
            showIf: isCreditPayment,
          },
          {
            key: 'savingId',
            label: 'Masukkan ke Tabungan',
            type: 'select',
            optional: true,
            optionsOf: (f) => [
              ...(f.walletId === f.toWalletId
                ? []
                : [{ value: 'none', label: 'Tidak' }]),
              ...(savingsFor(f.toWalletId).length > 0
                ? savingsFor(f.toWalletId)
                : [{ value: '', label: 'Belum ada tabungan di dompet ini' }]),
            ],
            requiredIf: (f) => isTransfer(f) && f.walletId === f.toWalletId,
            showIf: (f) =>
              isTransfer(f)
              && (f.walletId === f.toWalletId || savingsFor(f.toWalletId).length > 0),
          },
          {
            key: 'isInstallment',
            label: 'Dicicil?',
            type: 'segmented',
            options: [
              { value: 'no', label: 'Tidak' },
              { value: 'yes', label: 'Ya' },
            ],
            showIf: usesCreditCard,
          },
          {
            key: 'installmentTenor',
            label: 'Berapa Bulan',
            type: 'number',
            placeholder: 'Contoh: 12',
            requiredIf: (f) => usesCreditCard(f) && f.isInstallment === 'yes',
            showIf: (f) => usesCreditCard(f) && f.isInstallment === 'yes',
          },
          {
            key: 'installmentPricingMode',
            label: 'Yang Kamu Tahu',
            type: 'segmented',
            options: [
              { value: 'monthly', label: 'Cicilan/bulan' },
              { value: 'item_total', label: 'Harga Barang' },
            ],
            hint: 'Angka lainnya dihitung otomatis.',
            showIf: (f) => usesCreditCard(f) && f.isInstallment === 'yes',
          },
          {
            key: 'installmentItemTotal',
            label: 'Harga Barang',
            type: 'number',
            placeholder: '0',
            showIf: (f) => usesCreditCard(f) && f.isInstallment === 'yes' && f.installmentPricingMode === 'item_total',
          },
          {
            key: 'installmentInterestTotal',
            label: 'Total Bunga',
            type: 'number',
            placeholder: '0 kalau tanpa bunga',
            optional: true,
            showIf: (f) => usesCreditCard(f) && f.isInstallment === 'yes',
          },
          {
            key: 'installmentItemComputed',
            label: 'Harga Barang',
            type: 'computed',
            computedValue: (f) => {
              const quote = quoteForInstallmentForm(f);
              return quote ? formatIDR(quote.itemTotal) : 'Isi cicilan dan jumlah bulan dulu';
            },
            showIf: (f) => usesCreditCard(f) && f.isInstallment === 'yes' && f.installmentPricingMode !== 'item_total',
          },
          {
            key: 'installmentTotalComputed',
            label: 'Total yang Harus Dibayar',
            type: 'computed',
            computedValue: (f) => {
              const quote = quoteForInstallmentForm(f);
              return quote ? formatIDR(quote.totalPayable) : 'Isi rincian cicilan dulu';
            },
            hint: 'Seluruhnya memakai limit kartu.',
            showIf: (f) => usesCreditCard(f) && f.isInstallment === 'yes',
          },
          {
            key: 'installmentMonthlyComputed',
            label: 'Cicilan per Bulan',
            type: 'computed',
            computedValue: (f) => {
              const quote = quoteForInstallmentForm(f);
              return quote ? formatIDR(quote.monthlyAmount) : 'Isi harga dan jumlah bulan dulu';
            },
            hint: 'Sisa pembulatan masuk ke cicilan terakhir.',
            showIf: (f) => usesCreditCard(f) && f.isInstallment === 'yes' && f.installmentPricingMode === 'item_total',
          },
          {
            key: 'installmentPaidMonths',
            label: 'Sudah Dibayar Berapa Kali',
            type: 'number',
            optional: true,
            placeholder: '0',
            hint: 'Untuk cicilan yang sudah berjalan. Berikutnya jatuh tempo di tanggal transaksi ini.',
            showIf: (f) => usesCreditCard(f) && f.isInstallment === 'yes',
          },
          {
            key: 'installmentRemainingMonths',
            label: 'Sisa Cicilan',
            type: 'computed',
            computedValue: (f) => {
              const tenor = toNumber(f.installmentTenor);
              return tenor > 0
                ? `${Math.max(0, tenor - toNumber(f.installmentPaidMonths))} kali lagi`
                : 'Isi jumlah bulan dulu';
            },
            hint: 'Masuk tagihan kartu tiap bulan.',
            showIf: (f) => usesCreditCard(f) && f.isInstallment === 'yes',
          },
          {
            key: 'pillar',
            label: 'Kelompok',
            type: 'select',
            options: EXPENSE_PILLAR_OPTIONS,
            showIf: isExpense,
          },
          {
            key: 'debtor',
            label: 'Siapa yang Berutang',
            placeholder: 'Pilih atau ketik nama',
            requiredIf: (f) => isExpense(f) && f.pillar === 'Receivables',
            showIf: (f) => isExpense(f) && f.pillar === 'Receivables',
            suggestions: debtorSuggestions,
          },
          {
            key: 'subCategory',
            label: 'Kategori',
            labelOf: (f) => f.pillar === 'Giving' ? 'Jenis Giving' : 'Kategori',
            type: 'select',
            optionsOf: (f) => Object.keys(PILLAR_EXPENSE_TREE[f.pillar] ?? {})
              .map((name) => ({ value: name, label: name })),
            showIf: (f) => isExpense(f) && Boolean(f.pillar) && f.pillar !== 'Receivables',
          },
          {
            key: 'categoryDetail',
            label: 'Subkategori',
            labelOf: (f) => f.pillar === 'Giving'
              ? f.subCategory === 'Offerings' ? 'Jenis Persembahan' : 'Tujuan Taburan'
              : 'Subkategori',
            type: 'select',
            optionsOf: (f) => {
              const details = PILLAR_EXPENSE_TREE[f.pillar]?.[f.subCategory] ?? [];
              return details.map((name) => ({ value: name, label: name }));
            },
            showIf: (f) =>
              isExpense(f)
              && (PILLAR_EXPENSE_TREE[f.pillar]?.[f.subCategory]?.length ?? 0) > 0,
          },
          {
            key: 'incomePillar',
            label: 'Kelompok',
            type: 'select',
            options: topCategories(INCOME_TREE),
            showIf: isIncome,
          },
          {
            key: 'incomeCategory',
            label: 'Kategori',
            type: 'select',
            optionsOf: (f) => midCategories(INCOME_TREE, f.incomePillar),
            showIf: isIncome,
          },
          {
            key: 'benefitScope',
            label: 'Untuk Siapa?',
            type: 'segmented',
            options: [
              { value: 'self', label: 'Diri Sendiri' },
              { value: 'shared', label: 'Dipakai Bersama' },
            ],
            showIf: (f) => isExpense(f) && f.pillar !== 'Giving' && f.pillar !== 'Receivables',
          },
          {
            key: 'receivableId',
            label: 'Piutang yang Dilunasi',
            type: 'select',
            options: receivableOptions.length > 0
              ? receivableOptions
              : [{ value: '', label: 'Belum ada piutang aktif' }],
            showIf: (f) => isIncome(f) && f.incomeCategory === RECEIVABLE_SETTLEMENT_CATEGORY,
          },
          {
            key: 'includeBudget',
            label: 'Masuk Anggaran?',
            type: 'segmented',
            options: [
              { value: 'no', label: 'Tidak' },
              { value: 'yes', label: 'Ya' },
            ],
            showIf: isBudgetable,
          },
          {
            key: 'budgetId',
            label: 'Anggaran',
            type: 'select',
            options: budgetOptions.length > 0
              ? budgetOptions
              : [{ value: '', label: 'Belum ada anggaran di periode ini' }],
            showIf: (f) => isBudgetable(f) && f.includeBudget === 'yes',
          },
          {
            key: 'note',
            label: 'Catatan',
            placeholder: 'Boleh kosong',
            optional: true,
            suggestions: noteSuggestions,
          },
        ],
        defaults: {
          txType: 'expense',
          date: '',
          amount: '',
          walletId: defaultWalletId,
          toWalletId: '',
          savingId: 'none',
          pillar: '',
          subCategory: '',
          categoryDetail: '',
          debtor: '',
          benefitScope: 'self',
          incomeCategory: '',
          incomePillar: '',
          receivableId: '',
          includeBudget: 'no',
          budgetId: '',
          isInstallment: 'no',
          installmentTenor: '',
          installmentPaidMonths: '',
          installmentPricingMode: 'monthly',
          installmentItemTotal: '',
          installmentInterestTotal: '0',
          cashAdvanceFee: '',
          note: '',
        },
      };

      const configs: Record<CreateType, FormConfig> = {
        wallet: {
          title: 'Dompet',
          description: '',
          fields: [
            {
              key: 'medium',
              label: 'Jenis Dompet',
              type: 'select',
              options: [
                { value: 'bank', label: 'Kartu Debit' },
                { value: 'digital', label: 'Bank Digital' },
                { value: 'credit', label: 'Kartu Kredit' },
                { value: 'ewallet', label: 'E-wallet' },
                { value: 'cash', label: 'Tunai' },
              ],
            },
            {
              key: 'pasporVariant',
              label: 'Jenis Paspor BCA',
              type: 'select',
              options: [
                { value: 'Blue', label: 'Blue' },
                { value: 'Gold', label: 'Gold' },
                { value: 'Platinum', label: 'Platinum' },
              ],
              showIf: (f) => f.medium === 'bank' && f.bank === 'BCA',
            },
            {
              key: 'bank',
              label: 'Bank atau Layanan',
              type: 'select',
              optionsOf: (f) => walletProductsFor(f.medium).map((product) => ({
                value: product.value,
                label: product.label,
              })),
              showIf: (f) => Boolean(f.medium) && f.medium !== 'cash',
            },
            {
              key: 'balance',
              label: 'Saldo Saat Ini',
              type: 'number',
              showIf: (f) => f.medium !== 'credit',
            },
            {
              key: 'cardNetwork',
              label: 'Jaringan Kartu',
              type: 'select',
              optionsOf: (f) => [
                { value: 'visa', label: 'Visa' },
                { value: 'mastercard', label: 'Mastercard' },
                { value: 'gpn', label: 'GPN' },
              ],
              showIf: (f) => f.medium === 'bank' || f.medium === 'digital' || f.medium === 'credit',
            },
            // Rekening & kartu diidentifikasi 4 digit terakhir; e-wallet pakai nomor HP.
            { key: 'last4', label: '4 Digit Terakhir', placeholder: '0000', optional: true, showIf: (f) => f.medium === 'bank' || f.medium === 'digital' || f.medium === 'credit' },
            { key: 'phone', label: 'Nomor HP', placeholder: '08xxxxxxxxxx', optional: true, showIf: (f) => f.medium === 'ewallet' },
            {
              key: 'creditLimit',
              label: 'Limit Kartu',
              type: 'number',
              requiredIf: (f) => f.medium === 'credit',
              showIf: (f) => f.medium === 'credit',
            },
            {
              key: 'creditOutstanding',
              label: 'Tagihan yang Belum Dibayar',
              labelOf: () => create.isEdit ? 'Tagihan Periode Lalu' : 'Tagihan yang Belum Dibayar',
              type: 'number',
              optional: true,
              placeholder: '0',
              hint: create.isEdit
                ? 'Terisi otomatis tiap periode. Ubah kalau berbeda dengan lembar tagihan bank.'
                : 'Dipakai sebagai tagihan awal di periode pertama.',
              showIf: (f) => f.medium === 'credit',
            },
            {
              key: 'creditAvailable',
              label: 'Sisa Limit',
              type: 'computed',
              computedValue: (f) => {
                const limit = toNumber(f.creditLimit);
                const current = walletOptions.find((wallet) => wallet.value === create.id);
                const used = create.isEdit && current
                  ? cardPositionFor({
                    ...current.wallet,
                    creditLimit: limit,
                    previousPeriodBill: toNumber(f.creditOutstanding),
                  }).debt
                  : toNumber(f.creditOutstanding);
                return limit > 0
                  ? formatIDR(Math.max(0, limit - used))
                  : 'Isi limit dulu';
              },
              hint: create.isEdit
                ? 'Limit − tagihan − cicilan yang belum ditagih.'
                : 'Limit − tagihan.',
              showIf: (f) => f.medium === 'credit',
            },
          ],
          defaults: {
            name: '',
            medium: '',
            balance: '',
            bank: '',
            last4: '',
            phone: '',
            cardNetwork: '',
            creditLimit: '',
            creditOutstanding: '',
            pasporVariant: '',
          },
        },
        transaksi: transaksiConfig,
        // Transfer memakai form transaksi yang sama; hanya jenisnya sudah terpilih.
        transfer: { ...transaksiConfig, defaults: { ...transaksiConfig.defaults, txType: 'transfer', note: '' } },
        subscription: {
          title: 'Langganan',
          description: 'Hanya pengingat. Pembayarannya dicatat di Transaksi.',
          fields: [
            { key: 'name', label: 'Nama Layanan', placeholder: 'Contoh: Netflix' },
            {
              key: 'amount', label: 'Nominal per Tagihan', type: 'number',
            },
            {
              key: 'cycle',
              label: 'Ditagih Tiap',
              type: 'select',
              options: [
                { value: 'weekly', label: 'Minggu' },
                { value: 'monthly', label: 'Bulan' },
                { value: 'quarterly', label: '3 Bulan' },
                { value: 'yearly', label: 'Tahun' },
              ],
            },
            { key: 'nextBillingDate', label: 'Tagihan Berikutnya', type: 'date' },
            { key: 'noEndDate', label: 'Tanpa Tanggal Berakhir', type: 'checkbox', optional: true },
            {
              key: 'endDate', label: 'Tanggal Berakhir', type: 'date',
              showIf: (f) => f.noEndDate !== 'yes',
              requiredIf: (f) => f.noEndDate !== 'yes',
            },
            { key: 'reminderDaysBefore', label: 'Ingatkan Berapa Hari Sebelumnya', type: 'number' },
          ],
          defaults: {
            name: '',
            amount: '',
            cycle: '',
            nextBillingDate: '',
            noEndDate: 'yes',
            endDate: '',
            reminderDaysBefore: '',
          },
        },
        planning: {
          title: 'Rencana',
          description: 'Hanya simulasi, saldo tidak berubah.',
          fields: [
            { key: 'title', label: 'Nama Rencana', placeholder: 'Contoh: Dana darurat' },
            { key: 'target', label: 'Target', type: 'number' },
            { key: 'saved', label: 'Sudah Terkumpul', type: 'number' },
            { key: 'targetDate', label: 'Tanggal Target', type: 'date' },
            {
              key: 'status',
              label: 'Status',
              type: 'select',
              options: [
                { value: 'draft', label: 'Draf' },
                { value: 'active', label: 'Aktif' },
                { value: 'done', label: 'Selesai' },
              ],
            },
          ],
          defaults: { title: '', target: '', saved: '', targetDate: '', status: '' },
        },
        piutang: {
          title: 'Piutang',
          description: 'Uang yang harus kembali ke kamu.',
          fields: [
            { key: 'person', label: 'Nama Orang', placeholder: 'Contoh: Budi' },
            {
              key: 'amount',
              label: 'Nominal',
              type: 'number',
              hint: 'Saldo dompet tidak berubah.',
              showIf: (f) => f.receivableEdit !== 'locked',
            },
            {
              key: 'lockedAmount',
              label: 'Nominal',
              type: 'computed',
              computedValue: (f) => formatIDR(toNumber(f.amount)),
              hint: 'Mengikuti transaksi asalnya.',
              showIf: (f) => f.receivableEdit === 'locked',
            },
            { key: 'source', label: 'Untuk Apa', placeholder: 'Contoh: Pinjaman' },
            { key: 'date', label: 'Tanggal', type: 'date', showIf: (f) => !f.receivableEdit },
          ],
          defaults: { person: '', amount: '', source: '', date: '', receivableEdit: '' },
        },
        budget: {
          title: 'Anggaran',
          description: 'Batas belanja di periode berjalan.',
          fields: [
            { key: 'name', label: 'Nama Anggaran', placeholder: 'Contoh: Makan bulan ini' },
            { key: 'allocated', label: 'Batas', type: 'number' },
          ],
          defaults: { name: '', allocated: '' },
        },
        periode: {
          title: 'Periode',
          description: 'Anggaran dan laporan mengikuti tanggal ini.',
          fields: [
            { key: 'alias', label: 'Nama Periode', placeholder: 'Contoh: Juli 2027' },
            { key: 'start', label: 'Tanggal Mulai', type: 'date' },
            { key: 'end', label: 'Tanggal Selesai', type: 'date' },
            {
              key: 'activationMode',
              label: 'Setelah Dibuat',
              type: 'segmented',
              options: [
                { value: 'draft', label: 'Simpan jadi Draf' },
                { value: 'closeAndOpen', label: 'Langsung Mulai' },
              ],
              showIf: () => !create.isEdit && Boolean(activePeriod),
            },
            {
              key: 'currentPeriodSummary',
              label: 'Periode yang Ditutup',
              type: 'computed',
              computedValue: () => activePeriod
                ? `${activePeriod.alias} · ${new Date(activePeriod.start).toLocaleDateString(numLocale, { day: 'numeric', month: 'short', year: 'numeric' })} – ${new Date(activePeriod.end).toLocaleDateString(numLocale, { day: 'numeric', month: 'short', year: 'numeric' })}`
                : 'Tidak ada periode berjalan',
              hint: 'Transaksinya tidak bisa diubah lagi.',
              showIf: (f) => !create.isEdit && Boolean(activePeriod) && f.activationMode === 'closeAndOpen',
            },
            {
              key: 'transitionConfirmed',
              label: 'Transaksi sudah saya periksa. Periode berjalan boleh ditutup.',
              type: 'checkbox',
              requiredIf: (f) => f.activationMode === 'closeAndOpen',
              showIf: (f) => !create.isEdit && Boolean(activePeriod) && f.activationMode === 'closeAndOpen',
            },
          ],
          defaults: {
            alias: '',
            start: '',
            end: '',
            activationMode: activePeriod ? 'draft' : 'open',
            transitionConfirmed: '',
          },
        },
        orang: {
          title: 'Peserta',
          description: 'Ikut dibagi di tagihan ini.',
          fields: [
            { key: 'name', label: 'Nama Peserta', placeholder: 'Contoh: Doni' },
            { key: 'share', label: 'Bagian', type: 'number' },
          ],
          defaults: { name: '', share: '' },
        },
        tabungan: {
          title: 'Tabungan',
          description: 'Mulai dari Rp 0. Isi lewat Transfer.',
          fields: [
            { key: 'emoji', label: 'Ikon (emoji)', placeholder: '🎓' },
            { key: 'name', label: 'Nama Tabungan', placeholder: 'Contoh: Dana darurat' },
            {
              key: 'ownership',
              label: 'Untuk Siapa?',
              type: 'segmented',
              options: [
                { value: 'self', label: 'Diri Sendiri' },
                { value: 'other', label: 'Orang Lain' },
              ],
            },
            { key: 'walletId', label: 'Disimpan di Dompet', type: 'select', options: debitWallets },
            { key: 'target', label: 'Target', type: 'number' },
            { key: 'targetDate', label: 'Tanggal Target', type: 'date' },
          ],
          defaults: { emoji: '', name: '', ownership: 'self', walletId: '', target: '', targetDate: '' },
        },
        sisihkan: {
          title: 'Sisihkan',
          description: 'Diambil dari saldo dompet yang sama.',
          fields: [{ key: 'amount', label: 'Nominal', type: 'number' }],
          defaults: { amount: '' },
        },
        ambil: {
          title: 'Tarik',
          description: 'Kembali ke saldo dompet.',
          fields: [{ key: 'amount', label: 'Nominal', type: 'number' }],
          defaults: { amount: '' },
        },
        reminder: {
          title: 'Pengingat',
          description: 'Muncul di Kalender dan Beranda.',
          fields: [
            { key: 'title', label: 'Pengingat', placeholder: 'Contoh: Bayar uang sekolah' },
            { key: 'date', label: 'Tanggal', type: 'date' },
            { key: 'amount', label: 'Nominal', type: 'number', optional: true, hint: 'Tidak membuat transaksi.' },
            { key: 'note', label: 'Catatan', placeholder: 'Boleh kosong', optional: true },
          ],
          defaults: { title: '', date: '', amount: '', note: '' },
        },
      };
      return configs[type];
    },
    // cardPositionFor bergantung pada transactionOptions, installmentOptions, dan activePeriod.
    [walletOptions, debitWalletOptions, savingOptions, budgetOptions, receivableOptions, installmentOptions,
      transactionOptions, noteSuggestions, debtorSuggestions, prefs.defaultWalletId, create.isEdit, activePeriod,
      numLocale],
  );

  // Notifikasi dan status bacanya tersimpan per akun di PostgreSQL.
  useEffect(() => {
    if (!auth.user || !auth.workspaceId) return;
    const supabase = getBrowserSupabase();
    const workspaceId = auth.workspaceId;
    const loadNotifications = async () => {
      const { data, error } = await supabase.from('notifications').select('*')
        .eq('workspace_id', workspaceId)
        .eq('user_id', auth.user!.id)
        .order('created_at', { ascending: false })
        .limit(50);
      if (error) {
        console.error('Gagal memuat notifikasi Supabase', error);
        return;
      }
      const rows = data ?? [];
      setReadNotifs(rows.filter((row) => row.read_at).map((row) => row.id as string));
      setNotifications(rows.map((row) => ({
        id: row.id as string,
        ...notificationText(row.title as string, row.body as string),
        when: new Date(row.created_at as string).toLocaleDateString(numLocale, {
          day: 'numeric',
          month: 'short',
        }),
        tone: row.type === 'budget_overrun' || row.type === 'subscription_renewal' ? 'r' : 'e',
        icon: row.type === 'budget_overrun'
          ? <Gauge />
          : row.type === 'reminder_due'
            ? <Calendar />
            : row.type === 'subscription_ending'
              ? <Recur />
              : <Card />,
      })));
    };
    void loadNotifications();
    const channel = supabase.channel(`firstfruit-notifications-${workspaceId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'notifications',
        filter: `workspace_id=eq.${workspaceId}`,
      }, () => void loadNotifications())
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [auth.user, auth.workspaceId, dataVersion, numLocale]);

  const toggleNotifRead = async (id: string) => {
    const isRead = readNotifs.includes(id);
    setReadNotifs((current) => isRead ? current.filter((entry) => entry !== id) : [...current, id]);
    const { error } = await getBrowserSupabase().from('notifications')
      .update({ read_at: isRead ? null : new Date().toISOString() })
      .eq('id', id);
    if (error) {
      setReadNotifs((current) => isRead ? [...current, id] : current.filter((entry) => entry !== id));
      notify(`Notifikasi gagal diubah. Coba lagi.`);
    }
  };
  const markAllRead = async () => {
    const before = readNotifs;
    setReadNotifs(notifications.map((entry) => entry.id));
    const { error } = await getBrowserSupabase().rpc('mark_all_notifications_read', {
      p_workspace_id: auth.workspaceId!,
    });
    if (error) {
      setReadNotifs(before);
      notify(`Notifikasi gagal ditandai. Coba lagi.`);
    }
  };
  const unreadCount = notifications.filter((entry) => !readNotifs.includes(entry.id)).length;

  useEffect(() => {
    repos.receivables.list().then((receivables) => {
      setReceivableRecords(receivables);
      setReceivableOptions(
        receivables
          .filter((entry) => entry.status ? entry.status === 'open' || entry.status === 'partial' : !entry.settled)
          .map((entry) => ({
            value: entry.id,
            label: `${entry.person} · ${formatIDR(entry.amount - (entry.paid ?? 0))} (${entry.source})`,
          })),
      );
      // Nama dari piutang lama maupun yang masih aktif dapat dipilih ulang. Urutan
      // repository sudah terbaru lebih dahulu; deduplikasi mempertahankan penulisan terbaru.
      const seenDebtors = new Set<string>();
      setDebtorSuggestions(
        receivables.flatMap((entry) => {
          const person = entry.person.trim();
          const identity = person.toLocaleLowerCase('id-ID');
          if (!person || seenDebtors.has(identity)) return [];
          seenDebtors.add(identity);
          return [person];
        }),
      );
    });
  }, [repos, dataVersion]);

  useEffect(() => {
    setSavingsLoaded(false);
    repos.savings.list().then((savings) => {
      setSavingOptions(
        savings
          .filter((s) => !s.archived)
          .map((s) => ({
            value: s.id,
            label: `${s.emoji ? s.emoji + ' ' : ''}${s.name}`,
            walletId: s.walletId,
            balance: s.balance,
          })),
      );
      setSavingsLoaded(true);
    });
  }, [repos, dataVersion]);

  useEffect(() => {
    setWalletsLoaded(false);
    repos.wallets.list().then((wallets) => {
      setActiveWalletOptions(wallets.map((wallet) => walletOption(wallet)));
      setDebitWalletOptions(
        wallets.filter((w) => w.kind === 'debit').map((wallet) => ({ value: wallet.id, label: wallet.name })),
      );
      setWalletsLoaded(true);
    });
  }, [repos, dataVersion]);

  useEffect(() => {
    // Anggaran berdiri sendiri dari kategori transaksi dan hanya dapat dipilih
    // oleh transaksi di periode aktif yang sama.
    setTransactionsLoaded(false);
    setInstallmentsLoaded(false);
    Promise.all([repos.budgets.list(), repos.transactions.list(), repos.installments.list(), repos.periods.list()])
      .then(([budgets, txs, installments, periods]) => {
      setTransactionOptions(txs);
      setTransactionsLoaded(true);
      setInstallmentOptions(installments);
      setInstallmentsLoaded(true);
      const activePeriod = periods.find(period => period.status === 'open')
        ?? periods.find(period => period.status == null && !period.closed);
      const budgetSource = activePeriod
        ?? periods.find((period) => period.status === 'closed' || period.closed);
      setPeriodBudgetSource(budgetSource?.alias ?? '');
      setPeriodBudgetTemplates(
        budgetSource
          ? budgets
              .filter((budget) => budget.periodId === budgetSource.id)
              .sort((a, b) => a.category.localeCompare(
                b.category,
                prefs.language === 'EN' ? 'en-US' : 'id-ID',
                { sensitivity: 'base' },
              ))
              .map(({ id, category, allocated }) => ({ id, category, allocated }))
          : [],
      );
      setBudgetOptions(
        activePeriod
          ? budgets
              .filter((budget) => budget.periodId === activePeriod.id)
              .sort((a, b) => a.category.localeCompare(
                b.category,
                prefs.language === 'EN' ? 'en-US' : 'id-ID',
                { sensitivity: 'base' },
              ))
              .map((budget) => ({ value: budget.id, label: budget.category }))
          : [],
      );
      // Catatan transaksi menjadi suggestion milik workspace ini. Urutan repository
      // sudah terbaru lebih dahulu; deduplikasi mempertahankan penulisan terbaru.
      const seenNotes = new Set<string>();
      setNoteSuggestions(
        txs.flatMap((transaction) => {
          const note = transaction.note?.trim();
          if (!note) return [];
          const identity = note.toLocaleLowerCase('id-ID');
          if (seenNotes.has(identity)) return [];
          seenNotes.add(identity);
          return [note];
        }),
      );
    });
  }, [repos, dataVersion, prefs.language]);

  // Pulihkan form aktif bila browser mobile membuang lalu memuat ulang tab.
  useEffect(() => {
    const userId = auth.user?.id;
    const workspaceId = auth.workspaceId;
    if (!userId || !workspaceId) return;
    try {
      const raw = sessionStorage.getItem(`${ACTIVE_FORM_KEY}:${userId}:${workspaceId}`);
      if (!raw) return;
      const saved = JSON.parse(raw) as Partial<CreateDescriptor>;
      if (!saved.type || !CREATE_TYPES.has(saved.type) || typeof saved.isEdit !== 'boolean') {
        sessionStorage.removeItem(`${ACTIVE_FORM_KEY}:${userId}:${workspaceId}`);
        return;
      }
      setFormDraftReady(false);
      setFormLoad(saved.id ? 'loading' : 'ready');
      setCreate({
        type: saved.type,
        isEdit: saved.isEdit,
        name: typeof saved.name === 'string' ? saved.name : undefined,
        id: typeof saved.id === 'string' ? saved.id : undefined,
        duplicate: Boolean(saved.duplicate),
        sourceSavingId: typeof saved.sourceSavingId === 'string' ? saved.sourceSavingId : undefined,
        sourceWalletId: typeof saved.sourceWalletId === 'string' ? saved.sourceWalletId : undefined,
      });
      setSheet('create');
    } catch {
      try { sessionStorage.removeItem(`${ACTIVE_FORM_KEY}:${userId}:${workspaceId}`); } catch { /* blocked */ }
    }
  }, [auth.user?.id, auth.workspaceId]);

  useEffect(() => {
    if (sheet !== 'create' || !auth.user || !auth.workspaceId) return;
    const keys = formStorageKeys(auth.user.id, auth.workspaceId, create);
    try {
      sessionStorage.setItem(keys.active, JSON.stringify(create));
    } catch {
      /* sessionStorage diblokir — form tetap berfungsi dengan state React. */
    }
  }, [auth.user?.id, auth.workspaceId, create, sheet]);

  useEffect(() => {
    if (sheet !== 'create') return;
    const config = formConfig(create.type);
    // Pengingat dibuat dari kalender: tanggal yang sedang dipilih dikirim lewat `name`.
    const presetDate = create.type === 'reminder' && !create.id && /^\d{4}-\d{2}-\d{2}$/.test(create.name || '')
      ? { date: create.name as string }
      : null;
    const presetSavingTransfer =
      create.type === 'transfer' && create.sourceSavingId && create.sourceWalletId
        ? {
            txType: 'transfer',
            walletId: create.sourceWalletId,
            toWalletId: create.sourceWalletId,
            savingId: create.sourceSavingId,
          }
        : null;
    let savedDraft: Record<string, string> = {};
    if (auth.user && auth.workspaceId) {
      const keys = formStorageKeys(auth.user.id, auth.workspaceId, create);
      try {
        const raw = sessionStorage.getItem(keys.draft);
        const parsed = raw ? JSON.parse(raw) as Record<string, unknown> : {};
        savedDraft = Object.fromEntries(
          Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
        );
      } catch {
        try { sessionStorage.removeItem(keys.draft); } catch { /* blocked */ }
      }
    }
    if (savedDraft.note === 'Transaksi' || savedDraft.note === 'Transfer internal') {
      savedDraft = { ...savedDraft, note: '' };
    }
    setCreditPaymentInstallments({});
    setOriginalCreditPaymentInstallments({});
    setEditingTransaction(null);
    setLinkedOptions({});
    setLinkedWallets([]);
    setForm({ ...config.defaults, ...presetDate, ...savedDraft, ...presetSavingTransfer });
    // Draf baru disimpan setelah isinya termuat; form yang masih kosong tidak boleh menimpanya.
    setFormDraftReady(!create.id);
    if (!create.id) return;
    let cancelled = false;

    const loadLinked = async (transaction: Transaction) => {
      const [wallets, savings, budget, receivable] = await Promise.all([
        repos.wallets.list(),
        transaction.savingId ? repos.savings.list() : [],
        transaction.budgetId ? repos.budgets.get(transaction.budgetId) : null,
        transaction.settlesReceivableId ? repos.receivables.get(transaction.settlesReceivableId) : null,
      ]);
      const archivedIds = [...new Set([transaction.walletId, transaction.toWalletId])]
        .filter((id): id is string => Boolean(id) && !wallets.some((wallet) => wallet.id === id));
      const archived = (await Promise.all(archivedIds.map((id) => repos.wallets.get(id))))
        .filter((wallet): wallet is Wallet => wallet !== null);
      const options: Record<string, CategoryOption> = {};
      const saving = savings.find((entry) => entry.id === transaction.savingId);
      if (saving?.archived) options.savingId = { value: saving.id, label: `${saving.name} (diarsipkan)` };
      if (budget) options.budgetId = { value: budget.id, label: budget.category };
      if (receivable) {
        // Sisa sebelum pelunasan ini dicatat, karena nominal inilah yang sedang diedit.
        const outstanding = receivable.amount - (receivable.paid ?? 0) + transaction.amount;
        options.receivableId = {
          value: receivable.id,
          label: `${receivable.person} · ${formatIDR(outstanding)} (${receivable.source})`,
        };
      }
      return { options, wallets: archived.map((wallet) => walletOption(wallet, `${wallet.name} (diarsipkan)`)) };
    };

    const load = async () => {
      let data: unknown = null;
      if (create.type === 'wallet') data = await repos.wallets.get(create.id!);
      if (create.type === 'subscription') data = await repos.subscriptions.get(create.id!);
      if (create.type === 'planning') data = await repos.plans.get(create.id!);
      if (create.type === 'tabungan') data = await repos.savings.get(create.id!);
      if (create.type === 'piutang') data = await repos.receivables.get(create.id!);
      if (create.type === 'budget') data = await repos.budgets.get(create.id!);
      if (create.type === 'reminder') data = await repos.reminders.get(create.id!);
      if (create.type === 'periode') data = await repos.periods.get(create.id!);
      if (create.type === 'transaksi' || create.type === 'transfer') {
        data = await repos.transactions.get(create.id!);
      }
      if (cancelled || create.type === 'sisihkan' || create.type === 'ambil') return;
      if (!data) throw new Error('Data ini sudah dihapus.');
      const isTransaction = create.type === 'transaksi' || create.type === 'transfer';
      if (isTransaction && create.isEdit) {
        // Dompet arsip harus sudah ada di daftar sebelum form diisi: jenis dompetnya menentukan
        // field cicilan dan alokasi pembayaran mana yang tampil.
        const transaction = data as Transaction;
        try {
          const linked = await loadLinked(transaction);
          if (cancelled) return;
          setLinkedOptions(linked.options);
          setLinkedWallets(linked.wallets);
        } catch (caught) {
          if (cancelled) return;
          notify(caught instanceof Error ? caught.message : 'Rincian transaksi gagal dimuat. Coba lagi.');
        }
        setEditingTransaction(transaction);
      }
      const record = data as Record<string, unknown>;
      const storedAllocations = (record.creditPaymentInstallments ?? []) as NonNullable<Transaction['creditPaymentInstallments']>;
      const allocationState = Object.fromEntries(storedAllocations.map((allocation) => [
        allocation.installmentTransactionId,
        allocation.installmentsPaid,
      ]));
      if (record.type === 'transfer' && record.toWalletId) {
        selectedCreditCardRef.current = String(record.toWalletId);
      }
      setCreditPaymentInstallments(allocationState);
      setOriginalCreditPaymentInstallments(allocationState);

      const loaded = Object.fromEntries(
        config.fields
          .map((field) => {
            let value: unknown = record[field.key];
            if (field.key === 'txType') value = record.type;
            // Record dompet lama belum punya `medium` — turunkan dari `kind`.
            if (field.key === 'medium') {
              value = record.bank === 'blu by BCA'
                ? 'digital'
                : record.medium ?? (record.kind === 'credit' ? 'credit' : 'bank');
            }
            if (field.key === 'creditOutstanding') {
              value = record.kind === 'credit'
                ? record.previousPeriodBill ?? record.balance
                : undefined;
            }
            if (field.key === 'pasporVariant') {
              value = ['Blue', 'Gold', 'Platinum'].find((variant) =>
                String(record.name ?? '').toLocaleLowerCase('id-ID').includes(variant.toLocaleLowerCase('id-ID')),
              );
            }
            if (field.key === 'payer') value = record.type === 'income' ? record.recipient : undefined;
            if (field.key === 'debtor') value = record.type === 'expense' ? record.recipient : undefined;
            if (field.key === 'incomeNature') value = record.type === 'income' ? record.nature : undefined;
            if (field.key === 'nature') value = record.type === 'income' ? undefined : record.nature;
            if (field.key === 'owed') value = record.owedAmount;
            if (field.key === 'includeBudget') value = record.budgetId ? 'yes' : 'no';
            if (field.key === 'isInstallment') value = record.installmentTenorMonths ? 'yes' : 'no';
            if (field.key === 'installmentTenor') value = record.installmentTenorMonths;
            if (field.key === 'installmentPricingMode') value = record.installmentPricingMode;
            if (field.key === 'installmentItemTotal') value = record.installmentItemTotal;
            if (field.key === 'installmentInterestTotal') value = record.installmentInterestTotal;
            if (field.key === 'installmentPaidMonths') {
              value = record.installmentInitialPaidMonths ?? record.installmentPaidMonths;
            }
            // Duplikat pelunasan harus memilih piutangnya lagi; yang lama sudah terlunasi.
            if (field.key === 'receivableId') value = create.isEdit ? record.settlesReceivableId : undefined;
            if (field.key === 'name' && create.type === 'budget') value = record.category;
            if (field.key === 'noEndDate' && create.type === 'subscription') {
              value = record.endDate ? 'no' : 'yes';
            }
            if (field.type === 'date') value = value ? toDateInput(value as string) : undefined;
            return [field.key, value] as const;
          })
          // Hanya override default dengan nilai yang benar-benar ada — biar default
          // Nilai default bertahan untuk record lama yang belum punya field terkait.
          .filter(([, value]) => value != null && value !== '')
          .map(([key, value]) => [key, String(value)]),
      );
      // Kategori tersimpan cuma satu string — dipecah kembali jadi tiga tingkat pilihan.
      const storedCategory = (record.labels as string[] | undefined)?.at(-1) ?? (record.category as string | undefined);
      const spread = create.type === 'subscription'
        ? null
        : spreadCategory(storedCategory, record.type as string | undefined);
      // Tautan piutang yang menentukan jenisnya, bukan nama kategori yang tersimpan.
      const settlement = isTransaction && record.settlesReceivableId
        ? { incomePillar: 'Other Income', incomeCategory: RECEIVABLE_SETTLEMENT_CATEGORY }
        : null;
      const receivableEdit = create.type === 'piutang' && create.isEdit
        ? { receivableEdit: (data as ReceivableRecord).manual ? 'manual' : 'locked' }
        : null;
      setForm({ ...config.defaults, ...loaded, ...(spread ?? {}), ...settlement, ...receivableEdit, ...savedDraft });
    };
    load().then(
      () => {
        if (cancelled) return;
        setFormLoad('ready');
        setFormDraftReady(true);
      },
      () => { if (!cancelled) setFormLoad('error'); },
    );
    return () => { cancelled = true; };
    // `repos` dan `formConfig` sengaja bukan dependency: keduanya dapat memperoleh
    // identitas baru saat token/options disegarkan. Form hanya boleh diinisialisasi
    // ulang ketika pengguna membuka descriptor form baru atau sheet berubah.
  }, [create, sheet]);

  useEffect(() => {
    if (sheet !== 'create' || !formDraftReady || !auth.user || !auth.workspaceId) return;
    const keys = formStorageKeys(auth.user.id, auth.workspaceId, create);
    try {
      sessionStorage.setItem(keys.draft, JSON.stringify(form));
    } catch {
      /* sessionStorage diblokir — state React tetap menjadi fallback. */
    }
  }, [auth.user?.id, auth.workspaceId, create, form, formDraftReady, sheet]);

  // Yang baru berubah hanya kategorinya, jadi form langsung menunjukkan bagian itu.
  useEffect(() => {
    if (sheet !== 'create' || formLoad !== 'ready' || !create.releasedReceivable) return;
    // Hanya isi form yang digulir; scrollIntoView ikut menggeser judul panelnya keluar layar.
    const scroller = formScrollRef.current;
    const section = scroller?.querySelector('[data-field="pillar"]')?.closest('fieldset');
    if (scroller && section) {
      scroller.scrollTop += section.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    }
  }, [create, formLoad, sheet]);

  // Alokasi selalu terikat ke satu kartu tujuan. Saat kartu atau jenis transaksi
  // berubah, pilihan dari kartu sebelumnya tidak boleh ikut terbawa diam-diam.
  useEffect(() => {
    const isPayment = form.txType === 'transfer'
      && walletOptions.some((wallet) => wallet.value === form.toWalletId && wallet.kind === 'credit');
    const nextCardId = isPayment ? form.toWalletId : '';
    if (selectedCreditCardRef.current !== nextCardId) {
      selectedCreditCardRef.current = nextCardId;
      setCreditPaymentInstallments({});
      setOriginalCreditPaymentInstallments({});
    }
  }, [form.toWalletId, form.txType, walletOptions]);

  const close = useCallback(() => {
    if (sheet === 'create') clearCurrentFormDraft();
    setSheet(null);
  }, [clearCurrentFormDraft, sheet]);

  /**
   * Tombol/gestur kembali di ponsel harus menutup panel yang terbuka, bukan meninggalkan
   * aplikasi — panelnya menutupi layar penuh, jadi bagi pengguna itulah "halaman" saat ini.
   *
   * Caranya: satu entri riwayat semu didorong selama ada panel terbuka. Aksi kembali
   * memakan entri itu dan kita tinggal menutup panel; sebaliknya, menutup lewat tombol X
   * atau scrim harus memakai entri itu sendiri (history.back) supaya riwayat tidak
   * menumpuk dan tombol kembali berikutnya tidak jadi sekadar aksi kosong.
   *
   * `pushedSheetEntry` menandai siapa yang sudah memakai entrinya, sehingga history.back()
   * dari penutupan lewat UI tidak dikira aksi kembali pengguna dan menutup panel dua kali.
   */
  const pushedSheetEntry = useRef(false);
  const sheetOpen = sheet !== null;

  useEffect(() => {
    if (sheetOpen) {
      if (!pushedSheetEntry.current) {
        pushedSheetEntry.current = true;
        window.history.pushState({ sheetOpen: true }, '');
      }
      return;
    }
    if (pushedSheetEntry.current) {
      pushedSheetEntry.current = false;
      window.history.back();
    }
  }, [sheetOpen]);

  useEffect(() => {
    const onPopState = () => {
      if (!pushedSheetEntry.current) return;
      pushedSheetEntry.current = false;
      close();
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [close]);

  const saveForm = async (event: FormEvent) => {
    event.preventDefault();
    const isTransactionForm = create.type === 'transaksi' || create.type === 'transfer';
    const missingField = formConfig(create.type).fields.find((field) =>
      (!field.showIf || field.showIf(form))
      && (!isTransactionForm || showTransactionDetails || !field.advanced)
      && fieldIsRequired(field, form)
      && !form[field.key]?.trim(),
    );
    if (missingField) {
      notify(`${missingField.labelOf ? missingField.labelOf(form) : missingField.label} wajib diisi`);
      return;
    }
    if (isTransactionForm && form.txType === 'expense' && form.pillar === 'Giving' && !givingCategoryIsComplete(form)) {
      notify('Pilih rincian Giving dulu');
      return;
    }
    if (
      form.txType === 'transfer'
      && form.walletId === form.toWalletId
      && (!form.savingId || form.savingId === 'none')
    ) {
      notify('Pilih tabungan, atau pilih dompet tujuan lain');
      return;
    }
    if (
      form.txType === 'transfer'
      && form.walletId !== form.toWalletId
      && [form.walletId, form.toWalletId].every((walletId) =>
        walletOptions.some((wallet) => wallet.value === walletId && wallet.kind === 'credit'))
    ) {
      notify('Tarik tunai hanya bisa ke rekening, e-wallet, atau tunai');
      return;
    }
    if (create.type === 'periode' && form.end < form.start) {
      notify('Tanggal selesai harus setelah tanggal mulai');
      return;
    }
    if (
      create.type === 'periode'
      && !create.isEdit
      && form.activationMode === 'closeAndOpen'
      && activePeriod
      && form.start <= activePeriod.end.slice(0, 10)
    ) {
      notify(`Tanggal mulai harus setelah periode ${activePeriod.alias} selesai`);
      return;
    }
    setSaving(true);
    const id = create.id;
    const shouldUpdate = create.isEdit && Boolean(id);
    let extraNote = '';
    let closedPeriodName = '';

    try {
      if (create.type === 'wallet') {
        const category = form.medium || 'bank';
        const medium = (category === 'digital' ? 'bank' : category) as WalletMedium;
        const product = walletProduct(category, form.bank);
        const before = shouldUpdate ? await repos.wallets.get(id!) : null;
        const creditLimit = toNumber(form.creditLimit);
        const creditOutstanding = toNumber(form.creditOutstanding);
        if (medium === 'credit' && creditLimit <= 0) {
          notify('Limit kartu harus lebih dari Rp 0');
          return;
        }
        if (medium === 'credit' && creditOutstanding < 0) {
          notify('Tagihan periode lalu tidak boleh kurang dari Rp 0');
          return;
        }
        if (medium === 'credit' && creditOutstanding > creditLimit) {
          notify('Tagihan periode lalu melebihi limit kartu');
          return;
        }
        let reconciledCreditBalance = creditOutstanding;
        if (medium === 'credit' && shouldUpdate && before) {
          if (activePeriod) {
            // Baseline yang diisi pengguna harus menjadi asal liabilitas periode ini.
            // Ambil transaksi terbaru saat simpan supaya saldo internal tidak tertinggal
            // hanya karena daftar opsi form belum selesai dimuat.
            const latestTransactions = await repos.transactions.list();
            const periodStart = new Date(activePeriod.start);
            const periodEnd = new Date(activePeriod.end);
            periodStart.setHours(0, 0, 0, 0);
            periodEnd.setHours(23, 59, 59, 999);
            const cardPeriodTransactions = latestTransactions.filter((transaction) => {
              if (transaction.periodId) return transaction.periodId === activePeriod.id;
              const occurredAt = new Date(transaction.date);
              return occurredAt >= periodStart && occurredAt <= periodEnd;
            });
            const cardExpenses = cardPeriodTransactions
              .filter((transaction) => !transaction.adjustment
                && transaction.type === 'expense'
                && transaction.walletId === before.id)
              .reduce((sum, transaction) => sum + transaction.amount, 0);
            const cardPayments = cardPeriodTransactions
              .filter((transaction) => !transaction.adjustment
                && transaction.type === 'transfer'
                && transaction.toWalletId === before.id)
              .reduce((sum, transaction) => sum + transaction.amount, 0);
            reconciledCreditBalance = Math.max(0, creditOutstanding - cardPayments + cardExpenses);
          } else {
            // Tanpa periode aktif, pertahankan aktivitas yang sudah ada dan hanya
            // terapkan selisih baseline yang diedit.
            const previousBaseline = before.previousPeriodBill ?? before.balance;
            reconciledCreditBalance = Math.max(0, before.balance + creditOutstanding - previousBaseline);
          }
        }
        const payload = {
          name: medium === 'cash'
            ? 'Uang Tunai'
            : form.bank === 'BCA' && form.pasporVariant
              ? `Paspor BCA ${form.pasporVariant}`
              : product?.label ?? form.bank.trim(),
          // Akuntansi cuma mengenal aset vs liabilitas — e-wallet & tunai tetap 'debit'.
          kind: (medium === 'credit' ? 'credit' : 'debit') as 'debit' | 'credit',
          medium,
          // Tagihan awal kartu menjadi liabilitas pembuka. Saat diedit, saldo internal
          // direkonsiliasi menjadi baseline − pembayaran + belanja periode ini; selisihnya
          // dicatat sebagai jurnal penyesuaian oleh command database.
          balance: medium === 'credit'
            ? reconciledCreditBalance
            : toNumber(form.balance),
          bank: medium === 'cash' ? undefined : form.bank.trim() || undefined,
          last4: medium === 'bank' || medium === 'credit' ? form.last4.trim().slice(-4) || undefined : undefined,
          phone: medium === 'ewallet' ? form.phone.trim() || undefined : undefined,
          cardNetwork: medium === 'bank' || medium === 'credit'
            ? form.cardNetwork as CardNetwork
            : undefined,
          creditLimit: medium === 'credit' ? creditLimit : undefined,
          previousPeriodBill: medium === 'credit' ? creditOutstanding : undefined,
        };
        if (shouldUpdate) {
          await repos.wallets.update(id!, payload);
          const delta = payload.balance - (before?.balance ?? 0);
          if (before && delta !== 0) {
            extraNote = medium === 'credit'
              ? `, tagihan disesuaikan ${formatIDR(Math.abs(delta))}`
              : `, saldo disesuaikan ${formatIDR(Math.abs(delta))}`;
          }
        } else {
          const existingWallets = await repos.wallets.list();
          const createdWallet = await repos.wallets.create(payload);
          const isFirstNonCreditWallet =
            medium !== 'credit'
            && existingWallets.every((wallet) => wallet.kind === 'credit');
          if (isFirstNonCreditWallet) {
            setPref('defaultWalletId', createdWallet.id);
          }
        }
      }

      if (create.type === 'transaksi' || create.type === 'transfer') {
        const type = (form.txType || 'expense') as 'expense' | 'income' | 'transfer';
        const isTransfer = type === 'transfer';
        const isCreditPayment = isTransfer
          && walletOptions.some((wallet) => wallet.value === form.toWalletId && wallet.kind === 'credit');
        const usesCreditCard = type === 'expense'
          && walletOptions.some((wallet) => wallet.value === form.walletId && wallet.kind === 'credit');
        const cashAdvanceCard = isTransfer
          ? walletOptions.find((wallet) => wallet.value === form.walletId && wallet.kind === 'credit')
          : undefined;
        const cashAdvanceFee = cashAdvanceCard && !shouldUpdate ? toNumber(form.cashAdvanceFee) : 0;
        const installmentTenorMonths =
          usesCreditCard && form.isInstallment === 'yes' ? toNumber(form.installmentTenor) : undefined;
        const installmentPaidMonths =
          usesCreditCard && form.isInstallment === 'yes' ? toNumber(form.installmentPaidMonths) : undefined;
        const installmentTerms = installmentTenorMonths === undefined ? null : quoteForInstallmentForm(form);
        if (
          installmentTenorMonths !== undefined
          && (!Number.isInteger(installmentTenorMonths)
            || installmentTenorMonths < 2
            || installmentTenorMonths > 120)
        ) {
          notify('Cicilan harus antara 2 dan 120 bulan');
          return;
        }
        if (
          installmentPaidMonths !== undefined
          && (!Number.isInteger(installmentPaidMonths)
            || installmentPaidMonths < 0
            || installmentPaidMonths >= (installmentTenorMonths ?? 0))
        ) {
          notify('Yang sudah dibayar harus lebih sedikit dari jumlah bulan');
          return;
        }
        if (installmentTenorMonths !== undefined && !installmentTerms) {
          notify('Periksa lagi cicilan, bunga, dan jumlah bulan');
          return;
        }
        const amount = installmentTerms?.monthlyAmount ?? toNumber(form.amount);
        // Pembayaran yang sudah diposting boleh disimpan lagi selama nominalnya tidak naik.
        if (isCreditPayment && amount > postedPaymentAmount) {
          const destinationCard = walletOptions.find((wallet) => wallet.value === form.toWalletId);
          const paymentsThisPeriod = transactionOptions
            .filter((transaction) => transaction.type === 'transfer'
              && transaction.toWalletId === form.toWalletId
              && transaction.id !== (shouldUpdate ? id : undefined)
              && transactionIsInActivePeriod(transaction))
            .reduce((total, transaction) => total + transaction.amount, 0);
          const remainingPreviousBill = Math.max(
            0,
            (destinationCard?.previousPeriodBill ?? 0) - paymentsThisPeriod,
          );
          if (amount > remainingPreviousBill) {
            notify('Nominal melebihi sisa tagihan periode lalu');
            return;
          }
        }
        if (cashAdvanceCard) {
          if (!Number.isInteger(cashAdvanceFee) || cashAdvanceFee < 0) {
            notify('Periksa lagi biaya tarik tunai');
            return;
          }
          const { limit, available } = cardPositionFor(cashAdvanceCard.wallet);
          // Saat edit, nominal lama sudah terpakai di limit; database tetap menjaga batasnya.
          if (!shouldUpdate && limit > 0 && amount + cashAdvanceFee > available) {
            notify(`Tarik tunai dan biayanya melebihi sisa limit ${cashAdvanceCard.label} (${formatIDR(available)})`);
            return;
          }
        }
        const selectedInstallments = creditPaymentCandidates
          .flatMap((candidate) => {
            const installmentsPaid = creditPaymentInstallments[candidate.id];
            return installmentsPaid
              ? [{ installmentTransactionId: candidate.id, installmentsPaid }]
              : [];
          });
        if (isCreditPayment && creditPaymentAllocationTotal > amount) {
          notify('Cicilan yang dipilih melebihi nominal pembayaran');
          return;
        }
        const isPiutang = type === 'expense' && form.pillar === 'Receivables';
        // Talangan sebagian tidak punya field di form ini, jadi porsinya dipertahankan.
        const partialOwed = shouldUpdate && type === 'expense' && !isPiutang
          && (editingTransaction?.owedAmount ?? 0) < (editingTransaction?.amount ?? 0)
          ? editingTransaction?.owedAmount
          : undefined;
        const category = isTransfer
          ? ''
          : type === 'income'
            ? form.incomeCategory || form.incomePillar
            : form.categoryDetail && form.categoryDetail !== 'none'
              ? form.categoryDetail
              : form.subCategory || form.pillar;
        const settlesReceivableId = type === 'income'
          && form.incomeCategory === RECEIVABLE_SETTLEMENT_CATEGORY
          ? form.receivableId
          : undefined;
        const payload = {
          type,
          nature: 'fixed' as const,
          amount,
          walletId: form.walletId,
          toWalletId: isTransfer ? form.toWalletId : undefined,
          savingId: isTransfer && form.savingId && form.savingId !== 'none'
            ? form.savingId
            : undefined,
          labels: isCreditPayment ? [CREDIT_CARD_PAYMENT_TAG]
            : cashAdvanceCard ? [CASH_ADVANCE_TAG]
              : isTransfer ? [] : [category],
          budgetId: ((type === 'expense' && !isPiutang && installmentTenorMonths === undefined)
            || (isTransfer && !isCreditPayment && !cashAdvanceCard))
            && form.includeBudget === 'yes'
            ? form.budgetId
            : undefined,
          installmentTenorMonths,
          installmentPaidMonths,
          installmentItemTotal: installmentTerms?.itemTotal,
          installmentInterestTotal: installmentTerms?.interestTotal,
          installmentPricingMode: installmentTerms
            ? form.installmentPricingMode === 'item_total' ? 'item_total' as const : 'monthly' as const
            : undefined,
          creditPaymentInstallments: isCreditPayment ? selectedInstallments : undefined,
          // Receivables tidak memiliki pemanfaatan. Database saat ini menyimpan
          // default internal `self`, tetapi transaksi tersebut dikecualikan dari
          // seluruh tampilan analitik pemanfaatan.
          benefitScope: isPiutang
            ? undefined
            : type === 'expense' && form.pillar === 'Giving'
            ? 'other' as const
            : form.benefitScope === 'shared' ? 'shared' as const : 'self' as const,
          note: form.note.trim() || undefined,
          recipient: isPiutang
            ? form.debtor.trim() || undefined
            : partialOwed
              ? editingTransaction?.recipient
              : receivableRecords.find((entry) => entry.id === settlesReceivableId)?.person,
          isReceivable: isPiutang || Boolean(partialOwed) || undefined,
          owedAmount: isPiutang ? amount : partialOwed && Math.min(partialOwed, amount),
          settlesReceivableId,
          date: toIso(form.date),
        };
        shouldUpdate
          ? await repos.transactions.update(id!, payload)
          : await repos.transactions.create(payload);
        if (cashAdvanceCard && cashAdvanceFee > 0) {
          // Biaya dicatat terpisah agar tetap terbaca sebagai pengeluaran riil, sedangkan
          // pokok tarik tunai hanya memindahkan dana dari limit kartu ke dompet tujuan.
          try {
            await repos.transactions.create({
              type: 'expense',
              nature: 'fixed',
              amount: cashAdvanceFee,
              walletId: cashAdvanceCard.value,
              labels: [CASH_ADVANCE_FEE_CATEGORY],
              benefitScope: 'self',
              note: CASH_ADVANCE_FEE_NOTE,
              date: payload.date,
            });
            extraNote = `, biaya ${formatIDR(cashAdvanceFee)} ikut dicatat`;
          } catch (caught) {
            // Pokoknya sudah tersimpan: form tetap ditutup agar tidak tersimpan dua kali.
            const reason = caught instanceof Error ? caught.message : 'alasan tidak diketahui';
            extraNote = `. Biaya tarik tunai gagal dicatat (${reason}), catat sendiri sebagai pengeluaran kartu`;
          }
        }
      }

      if (create.type === 'subscription') {
        const payload = {
          name: form.name.trim(),
          amount: toNumber(form.amount),
          cycle: form.cycle as 'weekly' | 'monthly' | 'quarterly' | 'yearly',
          startDate: new Date().toISOString(),
          endDate: form.noEndDate === 'yes' ? null : toIso(form.endDate),
          nextBillingDate: toIso(form.nextBillingDate),
          reminderDaysBefore: toNumber(form.reminderDaysBefore),
          status: 'active' as const,
        };
        shouldUpdate
          ? await repos.subscriptions.update(id!, payload)
          : await repos.subscriptions.create(payload);
      }

      if (create.type === 'planning') {
        const payload = {
          title: form.title.trim(),
          target: toNumber(form.target),
          saved: toNumber(form.saved),
          targetDate: form.targetDate || undefined,
          status: form.status as 'draft' | 'active' | 'done',
        };
        shouldUpdate ? await repos.plans.update(id!, payload) : await repos.plans.create(payload);
      }

      if (create.type === 'tabungan') {
        const existing = shouldUpdate ? await repos.savings.get(id!) : null;
        const payload = {
          name: form.name.trim(),
          walletId: form.walletId,
          balance: existing?.balance ?? 0,
          ownership: form.ownership === 'other' ? 'other' as const : 'self' as const,
          target: form.target ? toNumber(form.target) : undefined,
          targetDate: form.targetDate || undefined,
          emoji: form.emoji.trim() || '🎯',
        };
        shouldUpdate ? await repos.savings.update(id!, payload) : await repos.savings.create(payload);
      }

      if (create.type === 'sisihkan' || create.type === 'ambil') {
        const saving = id ? await repos.savings.get(id) : null;
        const amount = toNumber(form.amount);
        if (!saving || amount <= 0) {
          notify('Isi nominal lebih dari Rp 0');
          return;
        }
        if (create.type === 'sisihkan') {
          const [wallets, savings] = await Promise.all([repos.wallets.list(), repos.savings.list()]);
          const wallet = wallets.find((w) => w.id === saving.walletId);
          const reservedOthers = savings
            .filter((s) => s.walletId === saving.walletId && !s.archived && s.id !== id)
            .reduce((sum, sv) => sum + sv.balance, 0);
          const available = (wallet?.balance ?? 0) - reservedOthers;
          if (amount > available) {
            notify(`Saldo ${wallet?.name ?? 'dompet'} yang bisa dipakai ${formatIDR(available)}`);
            return;
          }
          await repos.commands.adjustSaving(id!, amount, 'reserve');
        } else {
          if (amount > saving.balance) {
            notify(`Paling banyak ${formatIDR(saving.balance)}`);
            return;
          }
          await repos.commands.adjustSaving(id!, amount, 'release');
        }
      }

      if (create.type === 'piutang') {
        const details = { person: form.person.trim(), source: form.source.trim() || 'Pinjaman' };
        shouldUpdate
          ? await repos.receivables.update(id!, form.receivableEdit === 'locked'
            ? details
            : { ...details, amount: toNumber(form.amount) })
          : await repos.receivables.create({
              ...details,
              amount: toNumber(form.amount),
              date: toIso(form.date),
              settled: false,
            });
      }

      if (create.type === 'budget') {
        const payload = {
          category: form.name.trim(),
          allocated: toNumber(form.allocated),
          // Realisasi selalu berasal dari transaksi; repository tidak pernah menyimpan
          // nilai ini ke tabel budgets.
          spent: 0,
        };
        shouldUpdate ? await repos.budgets.update(id!, payload) : await repos.budgets.create(payload);
      }

      if (create.type === 'reminder') {
        const payload = {
          title: form.title.trim(),
          date: toIso(form.date),
          amount: form.amount ? toNumber(form.amount) : undefined,
          note: form.note.trim() || undefined,
          done: false,
        };
        shouldUpdate ? await repos.reminders.update(id!, payload) : await repos.reminders.create(payload);
      }

      if (create.type === 'periode') {
        const payload = {
          alias: form.alias.trim(),
          start: toIso(form.start),
          end: toIso(form.end),
          closed: false,
        };
        const closeCurrent = !shouldUpdate
          && form.activationMode === 'closeAndOpen'
          && Boolean(activePeriod);
        shouldUpdate
          ? await repos.periods.update(id!, payload)
          : await repos.commands.createPeriod({
              alias: payload.alias,
              start: payload.start,
              end: payload.end,
              budgetIds: periodCopyBudgetIds,
              closeCurrent,
            });
        if (closeCurrent && activePeriod) {
          closedPeriodName = activePeriod.alias;
          setPeriodId(null);
        }
      }

      bumpData();
      close();
      const savedAmount = formatIDR(toNumber(form.amount));
      notify(
        create.type === 'orang'
          ? `${form.name || 'Peserta'} ditambahkan`
          : create.type === 'periode' && closedPeriodName
            ? `${closedPeriodName} ditutup · ${form.alias.trim()} dibuka`
          : create.type === 'sisihkan'
            ? `${savedAmount} disisihkan ke ${create.name ?? 'tabungan'}`
            : create.type === 'ambil'
              ? `${savedAmount} ditarik dari ${create.name ?? 'tabungan'}`
              : `${formConfig(create.type).title} berhasil ${shouldUpdate ? 'diperbarui' : 'disimpan'}${extraNote}`,
      );
    } catch (caught) {
      notify(caught instanceof Error ? caught.message : 'Gagal disimpan. Coba lagi.');
    } finally {
      setSaving(false);
    }
  };

  const removeWallet = async (walletId: string): Promise<string> => {
    const [wallet, wallets] = await Promise.all([
      repos.wallets.get(walletId),
      repos.wallets.list(),
    ]);
    if (!wallet) return '';
    const fallback =
      wallets.find((entry) => entry.id === prefs.defaultWalletId && entry.id !== walletId && entry.kind === 'debit')
      ?? wallets.find((entry) => entry.id !== walletId && entry.kind === 'debit');

    if (wallet.balance > 0 && !fallback) {
      throw new Error('Buat dompet lain dulu untuk menampung saldonya');
    }
    await repos.commands.archiveWallet(walletId, fallback?.id);
    if (prefs.defaultWalletId === walletId) setPref('defaultWalletId', fallback?.id ?? '');
    if (wallet.balance <= 0 || !fallback) return '';
    return wallet.kind === 'credit'
      ? `, sisa tagihan ${formatIDR(wallet.balance)} dibayar dari ${fallback.name}`
      : `, saldo ${formatIDR(wallet.balance)} pindah ke ${fallback.name}`;
  };

  // Piutang dari pengeluaran: transaksinya tetap ada setelah piutangnya dihapus.
  const itemReceivable = item.type === 'piutang'
    ? receivableRecords.find((entry) => entry.id === item.id)
    : undefined;
  const itemSource = itemReceivable
    && transactionOptions.find((transaction) => transaction.id === itemReceivable.sourceTransactionId);
  const sourceBecomesGiving = Boolean(itemSource) && itemSource!.owedAmount === itemSource!.amount;
  const itemTransaction = item.type === 'transaksi' || item.type === 'transfer'
    ? transactionOptions.find((transaction) => transaction.id === item.id)
    : undefined;
  const walletName = (id?: string) => walletOptions.find((wallet) => wallet.value === id)?.label;
  const itemRows: Array<[string, string | undefined]> = itemTransaction ? [
    [t('item.amount'), formatIDR(itemTransaction.amount)],
    [t('tx.category'), itemTransaction.labels.join(' › ')],
    [t('item.wallet'), [itemTransaction.walletId, itemTransaction.toWalletId]
      .map(walletName).filter(Boolean).join(' → ')],
    [t('item.date'), new Date(itemTransaction.date).toLocaleDateString(
      prefs.language === 'EN' ? 'en-US' : 'id-ID', { day: 'numeric', month: 'long', year: 'numeric' },
    )],
  ] : itemReceivable ? [
    [t('piutang.outstanding'), formatIDR(itemReceivable.amount - (itemReceivable.paid ?? 0))],
    [t('item.source'), itemReceivable.source],
  ] : [];

  const removeItem = async () => {
    if (!item.id) {
      close();
      return;
    }
    setRemoving(true);
    try {
      if (item.type === 'piutang') {
        await repos.receivables.remove(item.id);
        bumpData();
        if (sourceBecomesGiving) {
          openCreate('transaksi', true, itemSource!.note, itemSource!.id, true);
        } else {
          close();
          notify(`Piutang ${item.name} dihapus`);
        }
        return;
      }
      let removalNote = '';
      if (item.type === 'wallet') removalNote = await removeWallet(item.id);
      if (item.type === 'subscription') await repos.subscriptions.remove(item.id);
      if (item.type === 'planning') await repos.plans.remove(item.id);
      if (item.type === 'tabungan') await repos.savings.remove(item.id);
      if (item.type === 'budget') await repos.budgets.remove(item.id);
      if (item.type === 'reminder') await repos.reminders.remove(item.id);
      if (item.type === 'periode') await repos.periods.remove(item.id);
      if (item.type === 'transaksi' || item.type === 'transfer') {
        await repos.transactions.remove(item.id);
      }
      bumpData();
      close();
      notify(`${item.name} dihapus${removalNote}`);
    } catch (caught) {
      notify(caught instanceof Error ? caught.message : 'Gagal dihapus. Coba lagi.');
    } finally {
      setRemoving(false);
    }
  };

  // Piutang dari transaksi periode berjalan diedit lewat transaksinya, supaya nominal,
  // dompet, dan piutangnya berubah bersama. Selain itu yang dibuka form piutang.
  const editItem = () => {
    if (item.type === 'piutang') {
      const sourceId = receivableRecords.find((entry) => entry.id === item.id)?.sourceTransactionId;
      const source = transactionOptions.find((transaction) => transaction.id === sourceId);
      if (source && transactionIsInActivePeriod(source)) {
        openCreate('transaksi', true, item.name, source.id);
        return;
      }
    }
    openCreate(item.type, true, item.name, item.id);
  };

  const editingClosedPeriod = Boolean(
    periods.find((period) => period.id === editingTransaction?.periodId)?.closed,
  );
  const editingPaidInstallment = Boolean(editingTransaction) && hasInstallmentPayments(editingTransaction!);
  // Batasnya sama dengan `transactionEditMode`; dikunci di form supaya tidak baru ditolak saat simpan.
  const lockedFields = new Set([
    ...(editingPaidInstallment ? ['txType', 'walletId', 'isInstallment'] : []),
    ...(editingClosedPeriod ? [
      'txType', 'date', 'amount', 'walletId', 'toWalletId', 'savingId', 'isInstallment',
      'receivableId', 'includeBudget', 'budgetId',
      ...(editingTransaction?.isReceivable ? ['pillar'] : []),
      ...(editingTransaction?.settlesReceivableId ? ['incomePillar', 'incomeCategory'] : []),
    ] : []),
  ]);

  const currentConfig = formConfig(create.type);
  const formDescription = editingClosedPeriod
    ? 'Periode ditutup: nominal dan dompet terkunci.'
    : editingPaidInstallment
      ? 'Sudah pernah dibayar: jenis dan kartu terkunci.'
      : currentConfig.description;
  const creditPaymentCandidates = installmentOptions
    .filter((transaction) =>
      transaction.type === 'expense'
      && transaction.walletId === form.toWalletId
      && Boolean(transaction.installmentTenorMonths)
      && (
        (transaction.installmentPaidMonths ?? 0) < (transaction.installmentTenorMonths ?? 0)
        || Boolean(originalCreditPaymentInstallments[transaction.id])
      ),
    )
    .map((transaction) => ({
      id: transaction.id,
      title: transaction.note?.trim() || transaction.merchant?.trim() || transaction.labels.at(-1) || 'Cicilan',
      date: transaction.date,
      amount: transaction.amount,
      transaction,
      tenor: transaction.installmentTenorMonths!,
      paid: Math.max(
        0,
        (transaction.installmentPaidMonths ?? 0) - (originalCreditPaymentInstallments[transaction.id] ?? 0),
      ),
    }));
  const installmentAllocationAmount = (candidate: typeof creditPaymentCandidates[number], count: number) =>
    installmentPaidAmount(candidate.transaction, candidate.paid + count)
      - installmentPaidAmount(candidate.transaction, candidate.paid);
  const creditPaymentAllocationTotal = creditPaymentCandidates.reduce(
    (total, candidate) => total + installmentAllocationAmount(candidate, creditPaymentInstallments[candidate.id] ?? 0),
    0,
  );
  const selectedCreditCard = walletOptions.find((wallet) =>
    wallet.value === form.toWalletId && wallet.kind === 'credit',
  );
  const previousBillPayments = selectedCreditCard
    ? transactionOptions
      .filter((transaction) => transaction.type === 'transfer'
        && transaction.toWalletId === selectedCreditCard.value
        && transaction.id !== (create.isEdit ? create.id : undefined)
        && transactionIsInActivePeriod(transaction))
      .reduce((total, transaction) => total + transaction.amount, 0)
    : 0;
  const previousBillAmount = selectedCreditCard?.previousPeriodBill ?? 0;
  const previousBillRemainingBeforeTransfer = Math.max(0, previousBillAmount - previousBillPayments);
  const creditPaymentAmount = toNumber(form.amount);
  const previousBillRemainingAfterTransfer = Math.max(
    0,
    previousBillRemainingBeforeTransfer - creditPaymentAmount,
  );
  const postedPaymentAmount = editingTransaction?.type === 'transfer'
    && editingTransaction.toWalletId === form.toWalletId ? editingTransaction.amount : 0;
  const creditPaymentExceedsPreviousBill = creditPaymentAmount
    > Math.max(previousBillRemainingBeforeTransfer, postedPaymentAmount);
  const moneyFieldContext = (field: FieldDefinition): { text: string; warning?: string } | null => {
    // Semua input nominal di form memakai Rp, sehingga hint mengikuti satuan yang sama.
    const formatted = (value: number) => `${value < 0 ? '−' : ''}${formatIDR(value)}`;
    const enteredAmount = toNumber(form[field.key]);
    if ((field.key === 'amount' || field.key === 'installmentItemTotal')
      && (create.type === 'transaksi' || create.type === 'transfer')) {
      if (!walletsLoaded) return { text: 'Memuat saldo' };
      const selected = walletOptions.find((option) => option.value === form.walletId);
      if (!selected) return { text: 'Pilih dompet dulu untuk melihat saldonya.' };
      if (selected.kind === 'credit') {
        if (!installmentsLoaded) return { text: 'Memuat sisa limit' };
        const { available } = cardPositionFor(selected.wallet);
        const quote = form.txType === 'expense' && form.isInstallment === 'yes' ? quoteForInstallmentForm(form) : null;
        const paid = quote ? toNumber(form.installmentPaidMonths) : 0;
        const alreadyPaid = quote
          ? installmentPaidTotal(quote.totalPayable, toNumber(form.installmentTenor), paid)
          : 0;
        const isCashAdvance = form.txType === 'transfer';
        const newCharge = quote
          ? quote.totalPayable - alreadyPaid
          : enteredAmount + (isCashAdvance ? toNumber(form.cashAdvanceFee) : 0);
        return {
          text: `Sisa limit ${formatted(available)}`,
          warning: !create.isEdit && (form.txType === 'expense' || isCashAdvance) && newCharge > available
            ? isCashAdvance ? 'Tarik tunai dan biayanya melebihi sisa limit.' : 'Melebihi sisa limit.'
            : undefined,
        };
      }
      if (!savingsLoaded) {
        return { text: `Saldo ${formatted(selected.wallet.balance)}` };
      }
      const reserved = savingOptions
        .filter((saving) => saving.walletId === selected.value)
        .reduce((total, saving) => total + saving.balance, 0);
      const available = selected.wallet.balance - reserved;
      return {
        text: reserved > 0
          ? `Bisa dipakai ${formatted(available)}, sisanya tabungan`
          : `Saldo ${formatted(available)}`,
        warning: !create.isEdit && form.txType !== 'income' && enteredAmount > available
          ? 'Melebihi saldo yang bisa dipakai.' : undefined,
      };
    }
    if (field.key === 'installmentInterestTotal') {
      const quote = quoteForInstallmentForm(form);
      return { text: quote
        ? `${((quote.interestTotal / quote.itemTotal) * 100).toLocaleString('id-ID', { maximumFractionDigits: 2 })}% dari harga barang`
        : 'Jumlah bunga dari awal sampai lunas.' };
    }
    if (field.key === 'amount' && (create.type === 'ambil' || create.type === 'sisihkan')) {
      if (!savingsLoaded) return { text: 'Memuat saldo' };
      const saving = savingOptions.find((option) => option.value === create.id);
      if (!saving) return null;
      if (create.type === 'ambil') {
        return {
          text: `Isi tabungan ${formatted(saving.balance)}`,
          warning: enteredAmount > saving.balance ? 'Melebihi isi tabungan.' : undefined,
        };
      }
      if (!walletsLoaded) return { text: 'Memuat saldo' };
      const wallet = walletOptions.find((option) => option.value === saving.walletId);
      if (!wallet) return null;
      const reserved = savingOptions
        .filter((option) => option.walletId === wallet.value)
        .reduce((total, option) => total + option.balance, 0);
      const available = wallet.wallet.balance - reserved;
      return {
        text: `Bisa dipakai ${formatted(available)}`,
        warning: enteredAmount > available ? 'Melebihi saldo yang bisa dipakai.' : undefined,
      };
    }
    if (field.key === 'target' && create.type === 'tabungan' && create.isEdit) {
      if (!savingsLoaded) return { text: 'Memuat saldo' };
      const saving = savingOptions.find((option) => option.value === create.id);
      return saving ? { text: `Terkumpul ${formatted(saving.balance)}` } : null;
    }
    return null;
  };
  const isTransactionForm = create.type === 'transaksi' || create.type === 'transfer';
  const visibleFormSections = groupFormFields(
    create.type,
    currentConfig.fields.filter((field) =>
      (!field.showIf || field.showIf(form))
      && (!isTransactionForm || showTransactionDetails || !field.advanced),
    ),
  );
  const formIsValid = visibleFormSections
    .flatMap((section) => section.fields)
    .every((field) => !fieldIsRequired(field, form) || Boolean(form[field.key]?.trim()))
    && !(isTransactionForm && form.txType === 'expense' && form.isInstallment === 'yes'
      && walletOptions.some((wallet) => wallet.value === form.walletId && wallet.kind === 'credit')
      && !quoteForInstallmentForm(form))
    && !(isTransactionForm && form.txType === 'expense' && form.pillar === 'Giving' && !givingCategoryIsComplete(form))
    && !(selectedCreditCard && creditPaymentExceedsPreviousBill);
  const hasTransactionDetails = isTransactionForm && currentConfig.fields.some((field) =>
    field.advanced && (!field.showIf || field.showIf(form)),
  );
  const transactionDetailsToggle = hasTransactionDetails ? (
    <button
      type="button"
      className={`optional-fields-toggle${showTransactionDetails ? ' open' : ''}`}
      onClick={() => setShowTransactionDetails((shown) => !shown)}
    >
      <span>
        <b>{showTransactionDetails ? 'Tutup rincian' : 'Tambah rincian'}</b>
        <small>Catatan, Tempat, atau Anggaran</small>
      </span>
      <Chevron />
    </button>
  ) : null;
  const showBack = !(['home', 'wallets', 'tx', 'subs'] as Tab[]).includes(tab);
  const screens: Record<Tab, React.ReactNode> = {
    home: <HomeScreen />,
    wallets: <WalletsScreen />,
    tx: <TransactionsScreen />,
    installments: <InstallmentsScreen />,
    subs: <SubscriptionsScreen />,
    budget: <BudgetScreen />,
    split: <SplitScreen />,
    piutang: <ReceivablesScreen />,
    planning: <PlanningScreen />,
    reports: <ReportsScreen />,
    calendar: <CalendarScreen />,
    // Key per periode: berpindah periode harus memulai layarnya bersih, termasuk
    // membatalkan panel tutup buku yang mungkin sedang terbuka.
    period: <PeriodScreen key={periodId ?? 'active'} />,
    profile: <ProfileScreen />,
  };

  const navButton = (entry: { tab: Tab; label: string; icon: React.ReactNode }) => (
    <button
      className={`side-link${tab === entry.tab ? ' on' : ''}`}
      key={entry.tab}
      onClick={() => go(entry.tab)}
    >
      {entry.icon}
      <span>{t(entry.label)}</span>
    </button>
  );

  return (
    <UICtx.Provider value={ui}>
      <div className="app" ref={appRef}>
        <aside className="sidebar">
          {/* Logo, bukan kartu akun. Sengaja satu baris tanpa keterangan di bawah nama:
              begitu ia jadi mark + nama + subjudul bertumpuk, bentuknya sama persis dengan
              kartu profil di dasar sidebar dan terbaca sebagai profil kedua. */}
          <button className="brand" onClick={() => go('home')} aria-label="Ke beranda">
            <span className="brand-logo" aria-hidden="true">
              <img className="brand-logo-light" src="/brand/logo.svg" alt="" />
              <img className="brand-logo-dark" src="/brand/logo-white.svg" alt="" />
            </span>
            <span className="wordmark">
              <b>First<span>Fruit</span></b>
              <small>Finance</small>
            </span>
          </button>
          {/* Aksi utama duduk langsung di bawah merek: mencatat transaksi adalah alasan
              paling sering aplikasi ini dibuka, jadi tidak boleh didahului kontrol lain. */}
          <button className="side-cta" onClick={ui.openAdd} aria-label={t('side.logCta')}>
            <Plus /><span>{t('side.logCta')}</span>
          </button>
          {/* Daftar menu digulir sendiri; merek, CTA, dan footer tetap di tempatnya. */}
          <div className="side-scroll">
            <div className="side-label">{t('side.main')}</div>
            <nav>{mainNavigation.map(navButton)}</nav>
            <div className="side-label">{t('side.tools')}</div>
            <nav>{toolNavigation.map(navButton)}</nav>
          </div>
          {/* Footer sidebar = konteks, bukan aksi: periode yang sedang dibaca dan akun yang
              sedang dipakai. Keduanya dikelompokkan di sini supaya kepala sidebar bersih
              untuk merek + satu aksi utama saja. */}
          <div className="side-foot">
            {/* Kartu ini menjawab "periode apa yang sedang saya baca, dan tinggal berapa
                lama" sekaligus jadi pemicu penggantinya. Isinya sengaja lebih dari sekadar
                nama: tanpa bar dan sisa hari, tombol ini hanya berguna saat ditekan —
                padahal ia permanen di layar dan bisa memberi kabar tanpa diminta.
                aria-label memuat nama + sisa waktu karena pembaca layar tidak menerima
                apa pun dari bar progres. */}
            <button
              className={`side-period${tab === 'period' || periodId ? ' on' : ''}${periodCard?.overdue ? ' overdue' : ''}`}
              onClick={() => setSheet('period')}
              aria-label={`${t('side.switchPeriod')} — ${periodCard ? `${periodCard.name}, ${periodCard.remaining}` : periodEmptyLabel}`}
            >
              <span className="sp-top">
                <Calendar />
                <span className="sp-eyebrow">{t('side.periodLabel')}</span>
                {periodCard && (
                  <span className={`sp-status${periodCard.draft ? ' draft' : ''}${periodCard.overdue ? ' overdue' : ''}`}>
                    {periodCard.status}
                  </span>
                )}
              </span>
              <span className="sp-name">
                <b>{periodCard ? periodCard.name : periodEmptyLabel}</b>
                {/* Chevron ke bawah, bukan ke kanan: tombol ini tidak memindahkan layar,
                    ia membuka daftar pilihan periode di atas halaman yang sedang dibuka —
                    afordans yang sama dengan pemilih/dropdown. */}
                <Chevron />
              </span>
              {periodCard && (
                <>
                  {/* aria-hidden: angkanya sudah disuarakan lewat aria-label tombol. */}
                  <span className="sp-bar" aria-hidden="true">
                    <i style={{ width: `${Math.round(periodCard.progress * 100)}%` }} />
                  </span>
                  <span className="sp-meta">
                    <span>{periodCard.range}</span>
                    <span>{periodCard.remaining}</span>
                  </span>
                </>
              )}
            </button>
            {/* Satu-satunya jalan ke Profil & preferensi dari sidebar — kartu ini sekaligus
                menunjukkan sedang masuk sebagai siapa, jadi link "Pengaturan" terpisah cuma
                menduplikasi tujuan yang sama. */}
            <button
              className={`side-profile${tab === 'profile' ? ' on' : ''}`}
              onClick={() => go('profile')}
              aria-label={t('side.settings')}
            >
              <span className="side-avatar">{prefs.name.trim()[0]?.toUpperCase() || 'A'}</span>
              <span><b>{prefs.name}</b><small>{prefs.email}</small></span>
              {/* Chevron ke kanan: kartu ini benar-benar berpindah ke layar Profil,
                  sama seperti baris navigasi lain di aplikasi. */}
              <ChevronR />
            </button>
          </div>
        </aside>

        {/* Wash gradien beranda dilukis di .workspace, bukan di dalam layar, supaya ia bisa
            berada di belakang topbar juga — itu yang membuat bagian atas terbaca sebagai satu
            bidang utuh, bukan kartu gradien yang ditempel di bawah header. */}
        <main className={`workspace${tab === 'home' ? ' home' : ''}`}>
          {/* Topbar berada DI DALAM .viewport supaya ia menggulir menyambung dengan konten.
              Kalau ia jadi anak langsung .workspace (kolom flex setinggi layar), ia otomatis
              terpaku di atas — dan itulah yang dulu membuatnya terasa sticky. Kini hanya
              .nav yang sengaja dipaku, lewat margin-top:auto. */}
          <div className="viewport" ref={viewportRef}>
            <header className={`topbar${tab === 'budget' ? ' budget-topbar' : ''}`}>
              {showBack ? (
                <button className="header-back" onClick={goBack} aria-label="Kembali">
                  <ArrowLeft />
                </button>
              ) : (
                <button className="avatar-btn" onClick={() => go('profile')} aria-label="Profil">{prefs.name.trim()[0]?.toUpperCase() || 'A'}</button>
              )}
              <div className="page-heading">
                <span>{t(`tab.${tab}.eyebrow`)}</span>
                <h1>{t(`tab.${tab}.title`)}</h1>
              </div>
              <button className="bell" onClick={ui.openNotif} aria-label="Notifikasi">
                <Bell />{unreadCount > 0 && <span className="bdot">{unreadCount > 9 ? '9+' : unreadCount}</span>}
              </button>
            </header>

            {isArchivePeriod && viewPeriod && tab !== 'period' && (
              <div className="archive-period-banner">
                <span className="archive-period-icon"><Lock /></span>
                <span>
                  <small>Arsip</small>
                  <b>{viewPeriod.alias}</b>
                </span>
                <button type="button" onClick={() => go('period')}>Ringkasan</button>
                <button type="button" onClick={() => setPeriodId(null)}>Periode Berjalan</button>
              </div>
            )}

            {/* Key dipasang di sini, bukan di .viewport: kalau di viewport, topbar ikut
                remount dan beranimasi ulang tiap kali data berubah. */}
            <div className="page" key={`${tab}-${dataVersion}`}>
              {tab === 'profile' || tab === 'split' ? screens[tab] : <DataGate>{screens[tab]}</DataGate>}
            </div>
          </div>

          <div className="nav"><div className="navbar">
            <button className={`nav-btn${tab === 'home' ? ' on' : ''}`} onClick={() => go('home')}><Home />{t('nav.home')}</button>
            <button className={`nav-btn${tab === 'tx' ? ' on' : ''}`} onClick={() => go('tx')}><ListIcon />{t('nav.tx')}</button>
            <button className="fab" onClick={ui.openAdd} aria-label={t('side.logCta')}><Plus /></button>
            <button className={`nav-btn${tab === 'wallets' ? ' on' : ''}`} onClick={() => go('wallets')}><WalletIcon />{t('nav.wallets')}</button>
            {/* Layar kecil tidak punya sidebar, jadi seluruh alat keuangan dikumpulkan di sini. */}
            <button
              className={`nav-btn${MORE_TABS.includes(tab) ? ' on' : ''}`}
              onClick={() => setSheet('more')}
            >
              <Grid />{t('nav.more')}
            </button>
          </div></div>
        </main>

        <div className={`scrim${sheet ? ' show' : ''}`} onClick={close} />

        {/* Menu alat keuangan untuk layar kecil — isinya sama dengan sidebar desktop. */}
        <section className={`sheet${sheet === 'more' ? ' show' : ''}`} aria-label={t('nav.more')}>
          <button className="sheet-close" onClick={close} aria-label="Tutup"><Close /></button>
          <div className="grab" /><h3>{t('more.title')}</h3>
          <p className="lead">{t('more.lead')}</p>
          {/* Sidebar tidak ada di layar kecil, jadi ini satu-satunya jalan ke daftar periode. */}
          <button className="act" onClick={() => setSheet('period')}>
            <span className="ax"><Calendar /></span> {periodLabel}
          </button>
          <div className="more-grid">
            {[...mainNavigation.filter((entry) => entry.tab !== 'home'), ...toolNavigation, ...extraNavigation].map((entry) => (
              <button
                key={entry.tab}
                className={`more-item${tab === entry.tab ? ' on' : ''}`}
                onClick={() => go(entry.tab)}
              >
                <span className="more-ic">{entry.icon}</span>
                <span>{t(entry.label)}</span>
              </button>
            ))}
          </div>
        </section>

        {/* Daftar periode. Ini pintu masuk seluruh alur periode: memilih salah satunya
            membuka laporannya, dan dari laporan itulah tutup buku dilakukan. */}
        <section className={`sheet${sheet === 'period' ? ' show' : ''}`} aria-label={t('side.switchPeriod')}>
          <button className="sheet-close" onClick={close} aria-label="Tutup"><Close /></button>
          <div className="grab" /><h3>{t('side.switchPeriod')}</h3>
          <p className="lead">{t('period.sheetLead')}</p>
          {periods.length === 0 ? (
            <div className="empty-state">
              <Calendar />
              <b>{t('period.emptyTitle')}</b>
              <span>{t('closing.noPeriods')}</span>
            </div>
          ) : (
            <div className="period-picker">
              {periods.map((entry) => {
                const days = Math.max(
                  1,
                  Math.round((+new Date(entry.end) - +new Date(entry.start)) / 86_400_000),
                );
                const dateRange = `${new Date(entry.start).toLocaleDateString(numLocale, { day: 'numeric', month: 'short' })} – ${new Date(entry.end).toLocaleDateString(numLocale, { day: 'numeric', month: 'short', year: 'numeric' })}`;
                return (
                  <div className={`period-row${entry.id === activePeriod?.id ? ' current' : ''}${entry.id === viewPeriod?.id ? ' selected' : ''}`} key={entry.id}>
                    <button
                      className="pr-main"
                      onClick={() => { setSheet(null); selectPeriod(entry.id); }}
                    >
                      <span className="pr-name">
                        {entry.alias}
                        <span className={`pstatus ${entry.status === 'open' || !entry.closed ? 'active' : 'draft'}`}>
                          {entry.status === 'draft'
                            ? t('planning.draft')
                            : entry.closed ? t('closing.statusClosed') : t('closing.statusActive')}
                        </span>
                      </span>
                      <span className="pr-range">{dateRange} · {days} {t('closing.daysUnit')}</span>
                    </button>
                    {entry.status !== 'closed' && (
                      <button
                        className="pr-edit"
                        onClick={() => ui.openItem(entry.alias, 'periode', entry.id)}
                        aria-label={t('common.edit')}
                        title={t('common.edit')}
                      >
                        <Pencil />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <button className="cta" onClick={() => openCreate('periode')}>
            <Plus />{t('period.create')}
          </button>
        </section>

        {/* Pemilih pintasan beranda. Memakai grid yang sama dengan sheet "Lainnya" —
            polanya identik (petak alat, keadaan `on`), jadi tidak perlu gaya baru. */}
        <section className={`sheet${sheet === 'tools' ? ' show' : ''}`} aria-label={t('home.toolsEditTitle')}>
          <button className="sheet-close" onClick={close} aria-label="Tutup"><Close /></button>
          <div className="grab" /><h3>{t('home.toolsEditTitle')}</h3>
          <p className="lead">{t('home.toolsEditLead', { n: prefs.homeTools.length })}</p>
          <div className="more-grid">
            {HOME_SHORTCUTS.map((entry) => {
              const picked = prefs.homeTools.includes(entry.id);
              return (
                <button
                  key={entry.id}
                  className={`more-item${picked ? ' on' : ''}`}
                  onClick={() => toggleHomeTool(entry.id)}
                  aria-pressed={picked}
                >
                  <span className="more-ic">{entry.icon}</span>
                  <span>{t(entry.label)}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section className={`sheet${sheet === 'notif' ? ' show' : ''}`} aria-label="Notifikasi">
          <button className="sheet-close" onClick={close} aria-label="Tutup"><Close /></button>
          <div className="grab" /><h3>{t('notif.title')}</h3>
          <p className="lead">{unreadCount > 0 ? t('notif.unread', { n: unreadCount }) : t('notif.allRead')}</p>
          {unreadCount > 0 && (
            <button className="notif-readall" onClick={() => void markAllRead()}><Check /> {t('notif.markAllRead')}</button>
          )}
          {notifications.length === 0 && (
            <div className="empty-state"><Bell /><b>{t('notif.emptyTitle')}</b><span>{t('notif.emptyBody')}</span></div>
          )}
          {notifications.map((entry) => {
            const isRead = readNotifs.includes(entry.id);
            return (
              <div className={`notif-item${isRead ? ' read' : ''}`} key={entry.id}>
                <div className={`ni ${entry.tone}`}>{entry.icon}</div>
                <div>
                  <div className="nt">{entry.title}</div>
                  <div className="nd">{entry.body}</div>
                  <div className={`nw${entry.tone === 'e' ? ' mint-text' : ''}`}>{entry.when}</div>
                </div>
                {/* Dibaca ditandai per notifikasi — membuka lonceng tidak lagi menghapus semuanya.
                    Titiknya digambar lewat ::before di CSS, jadi tombolnya tanpa anak. */}
                <button
                  className={`notif-read${isRead ? ' on' : ''}`}
                  onClick={() => void toggleNotifRead(entry.id)}
                  aria-label={isRead ? t('notif.markUnread') : t('notif.markRead')}
                  title={isRead ? t('notif.markUnread') : t('notif.markRead')}
                />
              </div>
            );
          })}
        </section>

        <section className={`sheet${sheet === 'item' ? ' show' : ''}`} aria-label="Pilihan">
          <button className="sheet-close" onClick={close} aria-label="Tutup"><Close /></button>
          <div className="grab" />
          {confirmingRemoval && itemReceivable ? (
            <>
              <h3>{t('piutang.deleteTitle')}</h3>
              <div className="outcome">
                <div className="gone">
                  <span className="ax"><Trash /></span>
                  <div>
                    <b>{t('piutang.deleteReceivable')}</b>
                    <small>{itemReceivable.person} · {formatIDR(itemReceivable.amount - (itemReceivable.paid ?? 0))}</small>
                  </div>
                  <em>{t('piutang.deleteGone')}</em>
                </div>
                {(itemReceivable.paid ?? 0) > 0 && (
                  <div>
                    <span className="ax"><Check /></span>
                    <div>
                      <b>{t('piutang.deletePaid')}</b>
                      <small>{formatIDR(itemReceivable.paid ?? 0)}</small>
                    </div>
                    <em>{t('piutang.deleteKept')}</em>
                  </div>
                )}
                {itemSource && (
                  <div>
                    <span className="ax"><ListIcon /></span>
                    <div>
                      <b>{t('piutang.deleteTx')}</b>
                      <small>{itemSource.note || itemSource.labels.at(-1)}</small>
                      {sourceBecomesGiving && (
                        <span className="shift">
                          <span className="chip">Receivables</span>
                          <ChevronR aria-hidden="true" />
                          <span className="chip" data-cat={categoryTone('Social')}>Giving › Social</span>
                        </span>
                      )}
                    </div>
                    <em>{t('piutang.deleteKept')}</em>
                  </div>
                )}
                <div>
                  <span className="ax"><WalletIcon /></span>
                  <div>
                    <b>{t('piutang.deleteBalance')}</b>
                    {walletName(itemSource?.walletId) && <small>{walletName(itemSource?.walletId)}</small>}
                  </div>
                  <em>{t('piutang.deleteSame')}</em>
                </div>
              </div>
              <div className="settlement-actions">
                <button type="button" className="settlement-cancel" disabled={removing} onClick={() => setConfirmingRemoval(false)}>
                  {t('common.cancel')}
                </button>
                <button type="button" className="cta danger" disabled={removing} onClick={() => void removeItem()}>
                  {removing ? t('common.deleting') : t('piutang.deleteCta')}
                </button>
              </div>
            </>
          ) : (
          <>
          <h3>{item.name}</h3>
          <p className="item-sub">{formConfig(item.type).title}</p>
          {itemRows.length > 0 && (
            <dl className="item-facts">
              {itemRows.map(([label, value]) => value && (
                <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
              ))}
            </dl>
          )}
          {!isArchivePeriod && item.type === 'tabungan' && (
            <>
              <button
                className="act"
                onClick={() => item.id && openSavingTransfer(item.id, item.name)}
              >
                <span className="ax"><Plus /></span> {t('common.add')}
              </button>
              <button className="act" onClick={() => openCreate('ambil', false, item.name, item.id)}>
                <span className="ax"><ArrowUp /></span> {t('wallets.take')}
              </button>
            </>
          )}
          {(!isArchivePeriod || item.type === 'periode') && (item.type !== 'periode' || itemPeriod?.status !== 'closed') && (
            <button className="act" onClick={editItem}>
              <span className="ax"><Pencil /></span> {t('common.edit')}
            </button>
          )}
          {/* Periode & tabungan tidak boleh diduplikat — keduanya harus unik. */}
          {!isArchivePeriod && item.type !== 'tabungan' && item.type !== 'periode' && (
            <button className="act" onClick={() => openCreate(item.type, false, item.name, item.id)}>
              <span className="ax"><Copy /></span> {t('common.duplicate')}
            </button>
          )}
          {(!isArchivePeriod || item.type === 'periode') && (item.type !== 'periode' || itemPeriod?.status === 'draft') && (
            <button
              className="act danger"
              disabled={removing}
              onClick={() => item.type === 'piutang' ? setConfirmingRemoval(true) : void removeItem()}
            >
              <span className="ax"><Trash /></span> {removing ? t('common.deleting') : t('common.delete')}
            </button>
          )}
          </>
          )}
        </section>

        <section className={`sheet form-sheet${sheet === 'create' ? ' show' : ''}`} aria-label="Form">
          <button className="sheet-close" onClick={close} aria-label="Tutup"><Close /></button>
          <div className="grab" />
          <h3>
            {create.type === 'sisihkan'
              ? `Sisihkan ke ${create.name ?? 'Tabungan'}`
              : create.type === 'ambil'
                ? `Tarik dari ${create.name ?? 'Tabungan'}`
                : `${create.isEdit ? 'Edit' : create.duplicate ? 'Duplikat' : 'Tambah'} ${currentConfig.title}`}
          </h3>
          {create.releasedReceivable && (
            <div className="form-notice" role="status">
              <Check aria-hidden="true" />
              <div><b>{t('piutang.deleteDone')}</b><small>{t('piutang.deleteNotice')}</small></div>
            </div>
          )}
          {formLoad === 'ready' && !create.releasedReceivable && formDescription && <p className="lead">{formDescription}</p>}
          {formLoad === 'loading' && <Skeleton rows={5} />}
          {formLoad === 'error' && (
            <div className="form-load-error">
              <p>{t('common.loadFailed')}</p>
              <button type="button" className="ghost-btn" onClick={() => { setFormLoad('loading'); setCreate({ ...create }); }}>
                {t('common.retry')}
              </button>
            </div>
          )}
          {formLoad === 'ready' && <form onSubmit={(event) => void saveForm(event)}>
            <div className="form-scroll" ref={formScrollRef}>
              <div className="form-grid">
              {visibleFormSections.map((section) => (
                <React.Fragment key={section.title}>
                  {section.title === 'Detail opsional' && transactionDetailsToggle}
                  <fieldset className="form-section">
                  <legend className={HEADED_SECTIONS.has(section.title) ? undefined : 'quiet'}>{section.title}</legend>
                  <div className="form-section-fields">
                    {section.fields.map((field) => {
                      // <label> hanya sah membungkus satu kontrol form asli. Select dan
                      // segmented di sini tersusun dari <button>, dan klik di dalam label
                      // diteruskan peramban ke kontrol berlabelnya — untuk select itu berarti
                      // trigger-nya, sehingga memilih opsi langsung membuka lagi dropdown yang
                      // baru saja ditutup. Keduanya memakai <div> dengan label eksplisit.
                      const native = field.type === 'text' || field.type === 'number' || field.type === 'date' || !field.type;
                      const Wrapper = native ? 'label' : 'div';
                      const labelId = `field-label-${field.key}`;
                      const fieldDisabled = lockedFields.has(field.key);
                      const moneyContext = MONEY_FIELDS.has(field.key) ? moneyFieldContext(field) : null;
                      const moneyHintId = `money-hint-${create.type}-${field.key}`;
                      return (
                <Wrapper className={`input-field${fieldDisabled ? ' disabled' : ''}`} key={field.key} data-field={field.key}>
                  {field.type !== 'checkbox' && (
                    <span id={native ? undefined : labelId}>
                      {field.labelOf ? field.labelOf(form) : field.label}
                      {fieldIsRequired(field, form) && <em className="required-mark">*</em>}
                    </span>
                  )}
                  {field.type === 'computed' ? (
                    <div className="computed-form-value" aria-live="polite">
                      <b>{field.computedValue?.(form) ?? '—'}</b>
                      {field.hint && <small>{field.hint}</small>}
                    </div>
                  ) : field.type === 'creditPaymentSummary' ? (
                    <div className={`credit-payment-summary${creditPaymentExceedsPreviousBill ? ' exceeds' : ''}`} aria-live="polite">
                      <div className="credit-payment-summary-opening">
                        <span>Tagihan</span>
                        <b>{formatIDR(previousBillAmount)}</b>
                      </div>
                      <div className="credit-payment-summary-breakdown">
                        {previousBillPayments > 0 && (
                          <div>
                            <span>Sudah Dibayar</span>
                            <b>−{formatIDR(previousBillPayments)}</b>
                          </div>
                        )}
                        <div>
                          <span>Pembayaran Ini</span>
                          <b>−{formatIDR(creditPaymentAmount)}</b>
                        </div>
                        <div className="credit-payment-summary-result">
                          <span>Sisa</span>
                          <b>{formatIDR(previousBillRemainingAfterTransfer)}</b>
                        </div>
                      </div>
                      {creditPaymentExceedsPreviousBill && (
                        <small className="credit-payment-summary-error">
                          Melebihi sisa tagihan.
                        </small>
                      )}
                      <small className="credit-payment-summary-note">
                        Belanja kartu periode ini ditagih di periode berikutnya.
                      </small>
                    </div>
                  ) : field.type === 'installmentAllocation' ? (
                    <div className="installment-allocation" aria-live="polite">
                      {creditPaymentCandidates.length === 0 ? (
                        <div className="installment-allocation-empty">
                          Kartu ini tidak punya cicilan aktif.
                        </div>
                      ) : (
                        <>
                          <div className="installment-allocation-list">
                            {creditPaymentCandidates.map((candidate) => {
                              const remaining = candidate.tenor - candidate.paid;
                              const selectedCount = creditPaymentInstallments[candidate.id] ?? 0;
                              const isSelected = selectedCount > 0;
                              const allocatedAmount = installmentAllocationAmount(candidate, selectedCount);
                              return (
                                <div className={`installment-allocation-card${isSelected ? ' selected' : ''}`} key={candidate.id}>
                                  <label className="installment-allocation-choice">
                                    <input
                                      type="checkbox"
                                      checked={isSelected}
                                      onChange={(event) => setCreditPaymentInstallments((current) => {
                                        const next = { ...current };
                                        if (event.target.checked) next[candidate.id] = 1;
                                        else delete next[candidate.id];
                                        return next;
                                      })}
                                    />
                                    <span>
                                      <b>{candidate.title}</b>
                                      <small>
                                        {new Date(candidate.date).toLocaleDateString(
                                          prefs.language === 'EN' ? 'en-US' : 'id-ID',
                                          { day: 'numeric', month: 'short', year: 'numeric' },
                                        )}
                                        {' · '}{candidate.paid}/{candidate.tenor} lunas · sisa {remaining} kali
                                      </small>
                                    </span>
                                  </label>
                                  {isSelected && (
                                    <label className="installment-allocation-count">
                                      <span>Bayar Berapa Kali</span>
                                      <input
                                        type="number"
                                        min={1}
                                        max={remaining}
                                        value={selectedCount}
                                        onChange={(event) => {
                                          const nextCount = Math.max(
                                            1,
                                            Math.min(remaining, Math.floor(Number(event.target.value) || 1)),
                                          );
                                          setCreditPaymentInstallments((current) => ({
                                            ...current,
                                            [candidate.id]: nextCount,
                                          }));
                                        }}
                                      />
                                      <b>{formatIDR(allocatedAmount)}</b>
                                    </label>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                          <div className={`installment-allocation-total${creditPaymentAllocationTotal > toNumber(form.amount) ? ' exceeds' : ''}`}>
                            <span>Untuk Cicilan</span>
                            <b>{formatIDR(creditPaymentAllocationTotal)}</b>
                          </div>
                        </>
                      )}
                      {field.hint && <small className="installment-allocation-hint">{field.hint}</small>}
                    </div>
                  ) : field.type === 'checkbox' ? (
                    <label className="form-checkbox-field">
                      <input
                        type="checkbox"
                        checked={form[field.key] === 'yes'}
                        onChange={(event) => setForm({
                          ...form,
                          [field.key]: event.target.checked ? 'yes' : '',
                        })}
                      />
                      <span>
                        {field.label}
                        {fieldIsRequired(field, form) && <em className="required-mark">*</em>}
                      </span>
                    </label>
                  ) : field.type === 'segmented' ? (
                    <>
                    <div
                      className={`form-segmented${field.options?.length === 2 ? ' two' : ''}${field.key === 'txType' ? ' transaction-types' : ''}`}
                      role="radiogroup"
                      aria-labelledby={labelId}
                    >
                      {(field.options ?? []).map((option) => (
                        <button
                          type="button"
                          role="radio"
                          disabled={fieldDisabled}
                          aria-checked={form[field.key] === option.value}
                          className={`${form[field.key] === option.value ? 'on ' : ''}${field.key === 'txType' ? `type-${option.value}` : ''}`.trim()}
                          key={option.value}
                          onClick={() => setForm(applyFieldChange(form, field.key, option.value))}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                    {field.hint && <small className="form-field-hint">{field.hint}</small>}
                    </>
                  ) : field.type === 'select' && form.pillar === 'Giving'
                    && (field.key === 'subCategory' || field.key === 'categoryDetail') ? (() => {
                    const options = field.optionsOf?.(form) ?? [];
                    const isDetail = field.key === 'categoryDetail';
                    const branch = GIVING_LABELS_ID[form.subCategory] ?? form.subCategory;
                    return (
                      <div className="giving-choice-step">
                        <div className="giving-choice-path" aria-hidden="true">
                          <span>Giving</span>
                          {isDetail && <><span className="giving-choice-separator">›</span><span>{branch}</span></>}
                        </div>
                        <div className="giving-choice-grid" role="radiogroup" aria-labelledby={labelId}>
                          {options.map((option) => {
                            const selected = form[field.key] === option.value;
                            return (
                              <button
                                type="button"
                                role="radio"
                                aria-checked={selected}
                                disabled={fieldDisabled}
                                className={`giving-choice${selected ? ' selected' : ''}`}
                                key={option.value}
                                onClick={() => setForm(applyFieldChange(form, field.key, option.value))}
                              >
                                <span className="giving-choice-text">
                                  <strong>{GIVING_LABELS_ID[option.value] ?? option.label}</strong>
                                  <small>{option.value}</small>
                                </span>
                                <span className="giving-choice-indicator" aria-hidden="true">{selected && <Check />}</span>
                              </button>
                            );
                          })}
                        </div>
                        {isDetail && givingCategoryIsComplete(form) && (
                          <p className="giving-choice-result" role="status">
                            Giving › {branch} › {GIVING_LABELS_ID[form.categoryDetail] ?? form.categoryDetail}
                          </p>
                        )}
                      </div>
                    );
                  })()
                  : field.type === 'select' ? (() => {
                    const options = withLinkedOption(
                      field.optionsOf ? field.optionsOf(form) : field.options ?? [],
                      linkedOptions[field.key],
                      // Piutang lama tetap bisa dipilih lagi setelah pilihannya sempat diganti.
                      field.key === 'receivableId' ? linkedOptions[field.key]?.value : form[field.key],
                    );
                    const selected = options.find((option) => option.value === (form[field.key] || ''));
                    const expanded = openSuggest === field.key;
                    return (
                      <div
                        className={`custom-select${expanded ? ' open' : ''}`}
                        data-dropdown-key={field.key}
                        data-dropdown-open={expanded ? 'true' : undefined}
                        // Hanya perpindahan fokus yang benar-benar keluar (Tab) yang menutup.
                        // Fokus yang hilang tanpa tujuan — scrollbar diseret, area kosong
                        // disentuh — diabaikan; itu urusan pointerdown di document.
                        onBlur={(event) => {
                          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
                            setOpenSuggest((current) => (current === field.key ? null : current));
                          }
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') {
                            event.preventDefault();
                            setOpenSuggest(null);
                          }
                        }}
                      >
                        <button
                          type="button"
                          disabled={fieldDisabled}
                          className={`custom-select-trigger${selected ? '' : ' placeholder'}`}
                          aria-haspopup="listbox"
                          aria-expanded={expanded}
                          aria-labelledby={labelId}
                          onClick={() => setOpenSuggest((current) => current === field.key ? null : field.key)}
                        >
                          <span>
                            {(selected?.label ?? (ID_FIELDS.has(field.key) ? '' : form[field.key])) || t('common.choose')}
                          </span>
                          <Chevron />
                        </button>
                        {expanded && (
                          <div className="suggest-list custom-select-list" role="listbox">
                            {groupOptions(options).map(([group, groupedOptions], groupIndex) => (
                              <div className="custom-select-group" key={`${group ?? 'options'}-${groupIndex}`}>
                                {group && <div className="custom-select-group-label">{group}</div>}
                                {groupedOptions.map((option) => (
                                  <button
                                    type="button"
                                    role="option"
                                    aria-selected={option.value === (form[field.key] || '')}
                                    className={option.value === (form[field.key] || '') ? 'on' : ''}
                                    key={option.value || `${field.key}-empty`}
                                    onClick={() => {
                                      setForm(applyFieldChange(form, field.key, option.value));
                                      setOpenSuggest(null);
                                    }}
                                  >
                                    <span>{option.label}</span>
                                    {option.value === (form[field.key] || '') && <Check />}
                                  </button>
                                ))}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })()
                  : MONEY_FIELDS.has(field.key) ? (
                    <div className="money-field-body">
                      <div className="money-input">
                        <span className="rp">Rp</span>
                        <input
                          type="text"
                          disabled={fieldDisabled}
                          inputMode="numeric"
                          value={groupThousands(form[field.key])}
                          placeholder={field.placeholder || '0'}
                          aria-describedby={moneyContext || field.hint ? moneyHintId : undefined}
                          onChange={(event) => setForm({ ...form, [field.key]: event.target.value.replace(/\D/g, '') })}
                          required={fieldIsRequired(field, form)}
                        />
                      </div>
                      {(moneyContext || field.hint) && (
                        <small className="money-field-hint" id={moneyHintId}>
                          {moneyContext?.text && <span>{moneyContext.text}</span>}
                          {field.hint && <span>{field.hint}</span>}
                          {moneyContext?.warning && <strong>{moneyContext.warning}</strong>}
                        </small>
                      )}
                    </div>
                  ) : (
                    // Field bersaran memakai dropdown milik aplikasi (bukan <datalist> bawaan
                    // browser) supaya tampilannya sama dengan select lain di form ini.
                    <div
                      className={
                        field.type === 'date' ? 'date-field' : field.suggestions ? 'suggest-field' : undefined
                      }
                      data-dropdown-key={field.suggestions ? field.key : undefined}
                      data-dropdown-open={openSuggest === field.key ? 'true' : undefined}
                      onBlur={(event) => {
                        if (
                          field.suggestions
                          && event.relatedTarget
                          && !event.currentTarget.contains(event.relatedTarget)
                        ) {
                          setOpenSuggest((current) => (current === field.key ? null : current));
                        }
                      }}
                      onKeyDown={(event) => {
                        if (field.suggestions && event.key === 'Escape') {
                          event.preventDefault();
                          setOpenSuggest(null);
                        }
                      }}
                    >
                      <input
                        type={field.type || 'text'}
                        disabled={fieldDisabled}
                        inputMode={field.type === 'number' ? 'numeric' : undefined}
                        value={form[field.key] || ''}
                        placeholder={field.placeholder}
                        autoComplete={field.suggestions ? 'off' : undefined}
                        onFocus={() => field.suggestions && setOpenSuggest(field.key)}
                        onClick={(event) => {
                          if (field.type !== 'date') return;
                          // Chromium hanya membuka kalender jika ikon native-nya diklik.
                          // Jadikan seluruh permukaan input sebagai pemicu yang sama.
                          try { event.currentTarget.showPicker(); } catch { /* fallback native */ }
                        }}
                        onChange={(event) => setForm({ ...form, [field.key]: event.target.value })}
                        min={field.type === 'number' ? 0 : undefined}
                        required={fieldIsRequired(field, form)}
                      />
                      {field.suggestions && field.suggestions.length > 0 && (
                        <Chevron className="suggest-chevron" />
                      )}
                      {field.type === 'date' && (
                        <Calendar className="date-field-icon" aria-hidden="true" />
                      )}
                      {field.type === 'date' && !form[field.key] && (
                        <span className="date-field-value date-field-placeholder" aria-hidden="true">
                          {field.placeholder || t('common.chooseDate')}
                        </span>
                      )}
                      {field.type === 'date' && form[field.key] && (
                        <span className="date-field-value" aria-hidden="true">
                          {new Date(`${form[field.key]}T00:00:00`).toLocaleDateString(
                            prefs.language === 'EN' ? 'en-US' : 'id-ID',
                            { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' },
                          )}
                        </span>
                      )}
                      {field.suggestions && openSuggest === field.key && (() => {
                        const typed = (form[field.key] || '').trim().toLowerCase();
                        const matches = field.suggestions
                          .filter((suggestion) => suggestion.toLowerCase().includes(typed));
                        if (matches.length === 0) return null;
                        return (
                          <div className="suggest-list">
                            {matches.map((suggestion) => (
                              <button
                                type="button"
                                key={suggestion}
                                onClick={() => {
                                  setForm({ ...form, [field.key]: suggestion });
                                  setOpenSuggest(null);
                                }}
                              >
                                {suggestion}
                              </button>
                            ))}
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </Wrapper>
                      );
                    })}
                  </div>
                </fieldset>
                </React.Fragment>
              ))}
              </div>
              {create.type === 'periode' && !create.isEdit && periodBudgetTemplates.length > 0 && (
                <div className="budget-copy-picker period-create-copy">
                  <div className="budget-copy-head">
                    <div>
                      <b>{t('closing.copyBudgetsTitle')}</b>
                      <small>{t('period.copyBudgetSource', { name: periodBudgetSource })}</small>
                    </div>
                    <span>{t('closing.selectedBudgets', {
                      selected: periodCopyBudgetIds.length,
                      total: periodBudgetTemplates.length,
                    })}</span>
                  </div>
                  <label className="budget-copy-all">
                    <input
                      type="checkbox"
                      checked={periodCopyBudgetIds.length === periodBudgetTemplates.length}
                      onChange={(event) => setPeriodCopyBudgetIds(
                        event.target.checked ? periodBudgetTemplates.map((budget) => budget.id) : [],
                      )}
                    />
                    <span>{t('closing.selectAllBudgets')}</span>
                  </label>
                  <div className="budget-copy-list">
                    {periodBudgetTemplates.map((budget) => (
                      <label key={budget.id}>
                        <input
                          type="checkbox"
                          checked={periodCopyBudgetIds.includes(budget.id)}
                          onChange={(event) => setPeriodCopyBudgetIds((currentIds) =>
                            event.target.checked
                              ? [...currentIds, budget.id]
                              : currentIds.filter((id) => id !== budget.id),
                          )}
                        />
                        <span>{budget.category}</span>
                        <b>{formatMoney(budget.allocated, prefs.currency, rate)}</b>
                      </label>
                    ))}
                  </div>
                  <small className="budget-copy-footnote">{t('closing.copyBudgetsDesc')}</small>
                </div>
              )}
              {hasTransactionDetails && !showTransactionDetails && transactionDetailsToggle}
            </div>
            <div className="form-actions">
              <button className="cta" disabled={saving || !formIsValid}>
                {saving
                  ? 'Menyimpan'
                  : create.type === 'sisihkan'
                    ? 'Sisihkan'
                    : create.type === 'ambil'
                      ? 'Tarik'
                      : create.isEdit
                        ? 'Simpan Perubahan'
                        : 'Simpan'}
              </button>
            </div>
          </form>}
        </section>

        <div className={`toast${toast ? ' show' : ''}`}>{toast}</div>
      </div>
    </UICtx.Provider>
  );
}

function WorkspaceApp({
  initialPreferences,
  initialWorkspaceId,
}: {
  initialPreferences?: Preferences;
  initialWorkspaceId?: string | null;
}) {
  const { workspaceId } = useAuthWorkspace();
  const hydratedPreferences = workspaceId === initialWorkspaceId
    ? initialPreferences
    : undefined;
  return (
    <RepositoryProvider>
      <Inner key={workspaceId} initialPreferences={hydratedPreferences} />
    </RepositoryProvider>
  );
}

export default function AppShell({
  initialUser,
  initialWorkspaces,
  initialWorkspaceId,
  initialPreferences,
}: {
  initialUser?: SupabaseUser | null;
  initialWorkspaces?: WorkspaceAccess[];
  initialWorkspaceId?: string | null;
  initialPreferences?: Preferences;
}) {
  return (
    <AuthProvider
      initialUser={initialUser}
      initialWorkspaces={initialWorkspaces}
      initialWorkspaceId={initialWorkspaceId}
    >
      <AuthBoundary>
        <WorkspaceApp
          initialPreferences={initialPreferences}
          initialWorkspaceId={initialWorkspaceId}
        />
      </AuthBoundary>
    </AuthProvider>
  );
}
