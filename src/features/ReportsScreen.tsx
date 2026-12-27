'use client';

import React, { useState } from 'react';
import { useBudgets, useDashboard, useTransactions, usePeriods } from '../application/hooks';
import { useUI, useMoney, useT } from '../components/AppShell';
import { Chevron, Download, TrendUp } from '../components/ui/icons';
import { addDays, dayKey, startOfDay } from '../core/domain/calendar';
import {
  actualExpenseAmount,
  isActualExpense,
  isActualIncome,
  isIncome,
} from '../core/domain/calculations';
import { categoryPath } from '../core/domain/categories';
import { isInstallmentTransaction } from '../core/domain/credit-card';
import { installmentSchedule } from '../core/domain/installment-schedule';
import {
  categoryTree, comparisonSpan, firstRecordedDay, groupBy, isHabitualExpense, noSpendDays,
  runwayDays, splitLargePurchases, transactionPath, weekdayPattern,
} from '../core/domain/report-insights';
import { forecastBudgetRealization, periodPatterns } from '../core/domain/period-patterns';
import PeriodPatternsScreen from './PeriodPatternsScreen';
import type { Transaction, TransactionBenefitScope, WalletKind } from '../core/domain/types';

type Range = 'daily' | 'activePeriod' | '3months' | '6months';
type Flow = 'expense' | 'actualExpense' | 'income' | 'actualIncome';

const CATEGORY_COLORS = ['#5BE9AA', '#8AB6F9', '#F5C26B', '#EF8676', '#B69AF6', '#71D4E8', '#E99AD1', '#9BC982'];

interface TrendBucket {
  key: string;
  label: string;
}

/**
 * Dampak transaksi pada likuiditas bersih (saldo aset − utang kartu).
 * - Pembelian cicilan langsung menambah utang sebesar seluruh angsuran yang tersisa,
 *   jadi deltanya seluruh jadwal, bukan hanya angsuran pertama.
 * - Penyesuaian kartu kredit dilewati: itu koreksi pembukuan tagihan (edit baseline,
 *   rekonsiliasi, angsuran yang ditagihkan), bukan uang yang bergerak.
 */
const cashDelta = (transaction: Transaction, walletKind?: WalletKind) => {
  if (transaction.adjustment && walletKind === 'credit') return 0;
  if (isInstallmentTransaction(transaction)) {
    return -installmentSchedule(transaction).reduce((sum, due) => sum + due.amount, 0);
  }
  if (transaction.type === 'income') return transaction.amount;
  if (transaction.type === 'expense') return -transaction.amount;
  return 0;
};

const realCashflowDelta = (transaction: Transaction) => {
  if (isActualIncome(transaction)) return transaction.amount;
  if (isActualExpense(transaction)) return -actualExpenseAmount(transaction);
  return 0;
};

const benefitScopeOf = (transaction: Transaction): TransactionBenefitScope => {
  if (transaction.type !== 'expense') return 'self';
  if (transactionPath(transaction)[0] === 'Giving') return 'other';
  return transaction.benefitScope === 'shared' ? 'shared' : 'self';
};

const monthKey = (value: Date | string) => {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
};

const calendarDays = (from: Date, to: Date) => {
  let count = 0;
  const cursor = new Date(from);
  while (cursor <= to) {
    count += 1;
    cursor.setDate(cursor.getDate() + 1);
  }
  return Math.max(1, count);
};

const trendBucketsFor = (range: Range, from: Date, to: Date, locale: string): TrendBucket[] => {
  const monthly = range === '3months' || range === '6months';
  const buckets: TrendBucket[] = [];
  const cursor = monthly
    ? new Date(from.getFullYear(), from.getMonth(), 1)
    : new Date(from);

  while (cursor <= to) {
    if (monthly) {
      const labelOptions: Intl.DateTimeFormatOptions = { month: 'short' };
      if (range === '6months') labelOptions.year = '2-digit';
      buckets.push({
        key: monthKey(cursor),
        label: cursor.toLocaleDateString(locale, labelOptions),
      });
      cursor.setMonth(cursor.getMonth() + 1);
    } else {
      buckets.push({
        key: dayKey(cursor),
        label: cursor.toLocaleDateString(locale, { day: 'numeric', month: 'short' }),
      });
      cursor.setDate(cursor.getDate() + 1);
    }
  }

  return buckets;
};

const sampledAxisLabels = (buckets: TrendBucket[]) => {
  if (buckets.length <= 6) return buckets;
  const step = Math.ceil((buckets.length - 1) / 5);
  return buckets.filter((_, index) =>
    index === 0 || index === buckets.length - 1 || index % step === 0,
  );
};

/** 7 Januari 2024 jatuh di hari Minggu — jangkar tetap untuk menamai indeks getDay(). */
const weekdayLabel = (weekday: number, locale: string, long = false) =>
  new Date(2024, 0, 7 + weekday).toLocaleDateString(locale, { weekday: long ? 'long' : 'short' });

export default function ReportsScreen() {
  const ui = useUI();
  const money = useMoney();
  const t = useT();
  const locale = ui.prefs.language === 'EN' ? 'en-US' : 'id-ID';
  const { data: allTransactions, loading: transactionsLoading } = useTransactions();
  const { budgets, loading: budgetsLoading } = useBudgets();
  const { periods, loading: periodsLoading } = usePeriods();
  const dashboard = useDashboard();
  const [section, setSection] = useState<'overview' | 'patterns'>('overview');
  const [range, setRange] = useState<Range>('activePeriod');
  const [flow, setFlow] = useState<Flow>('actualExpense');
  const [openSector, setOpenSector] = useState<string | null>(null);
  const [openWeekday, setOpenWeekday] = useState<number | null>(null);
  const [weekdayScope, setWeekdayScope] = useState('all');
  const [hoveredChartIndex, setHoveredChartIndex] = useState<number | null>(null);

  const today = startOfDay(new Date());
  const activePeriodEnd = dashboard.period
    ? startOfDay(new Date(dashboard.period.end))
    : today;
  const rangeEnd = range === 'activePeriod' && activePeriodEnd < today
    ? activePeriodEnd
    : today;
  const requestedRangeStart = (() => {
    if (range === 'daily') return addDays(rangeEnd, -6);
    if (range === 'activePeriod') {
      return dashboard.period
        ? startOfDay(new Date(dashboard.period.start))
        : new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), 1);
    }
    const months = range === '3months' ? 3 : 6;
    return new Date(rangeEnd.getFullYear(), rangeEnd.getMonth() - months + 1, 1);
  })();
  // Data periode draft/future tidak boleh membuat rentang terbalik.
  const rangeStart = requestedRangeStart <= rangeEnd ? requestedRangeStart : rangeEnd;
  const rangeEndExclusive = addDays(rangeEnd, 1);
  const inSelectedRange = (transaction: Transaction) => {
    const at = new Date(transaction.date);
    return at >= rangeStart && at < rangeEndExclusive;
  };

  // Penyesuaian saldo bukan perilaku pemasukan/pengeluaran dan transfer netral terhadap
  // arus kas. Keduanya tetap diperhitungkan secara tepat di rekonstruksi tren saldo.
  const transactions = allTransactions.filter(
    transaction => !transaction.adjustment && inSelectedRange(transaction),
  );
  const expenses = transactions.filter(transaction => transaction.type === 'expense');
  const incomeTransactions = transactions.filter(isIncome);
  const actualIncomeTransactions = transactions.filter(isActualIncome);
  const transfers = transactions.filter(transaction => transaction.type === 'transfer');
  const transferVolume = transfers.reduce((sum, transaction) => sum + transaction.amount, 0);
  const actualExpenseTransactions = expenses
    .map(transaction => ({ ...transaction, amount: actualExpenseAmount(transaction) }))
    .filter(transaction => transaction.amount > 0);
  const income = incomeTransactions.reduce((sum, transaction) => sum + transaction.amount, 0);
  const actualIncome = actualIncomeTransactions.reduce((sum, transaction) => sum + transaction.amount, 0);
  const spending = expenses.reduce((sum, transaction) => sum + transaction.amount, 0);
  const actualExpense = actualExpenseTransactions.reduce((sum, transaction) => sum + transaction.amount, 0);
  // Porsi yang menjadi piutang akan kembali, jadi bukan uang yang dipakai siapa pun.
  const benefitRows = ([
    ['self', t('reports.benefitSelf'), '#8AB6F9'],
    ['shared', t('reports.benefitShared'), '#F5C26B'],
    ['other', t('reports.benefitOther'), '#B69AF6'],
  ] as Array<[TransactionBenefitScope, string, string]>).map(([scope, label, color]) => ({
    scope, label, color,
    total: actualExpenseTransactions
      .filter(transaction => benefitScopeOf(transaction) === scope)
      .reduce((sum, transaction) => sum + transaction.amount, 0),
  }));
  const cashIn = income + transferVolume;
  const cashOut = spending + transferVolume;
  const netCashflow = actualIncome - actualExpense;
  const activeBudgets = dashboard.period
    ? budgets.filter(budget => budget.periodId === dashboard.period?.id)
    : [];
  const totalBudget = activeBudgets.reduce((sum, budget) => sum + budget.allocated, 0);
  const usedBudget = activeBudgets.reduce((sum, budget) => sum + budget.spent, 0);
  const budgetUsage = totalBudget ? Math.round((usedBudget / totalBudget) * 100) : 0;

  // Hari sebelum catatan pertama bukan "hari tanpa belanja": datanya memang belum ada.
  const firstDay = firstRecordedDay(allTransactions);
  const countedFrom = firstDay && firstDay > rangeStart && firstDay <= rangeEnd ? firstDay : rangeStart;
  const countedDays = calendarDays(countedFrom, rangeEnd);
  const dailyAverage = Math.round(actualExpense / countedDays);

  // ===== Rentang pembanding (aturannya di comparisonSpan) =====
  const activePeriod = dashboard.period;
  const previousPeriod = activePeriod
    ? periods
      .filter(period => period.status !== 'draft' && new Date(period.start) < new Date(activePeriod.start))
      .sort((a, b) => new Date(b.start).getTime() - new Date(a.start).getTime())[0] ?? null
    : null;
  const comparisonBasis = range === 'daily'
    ? null
    : range === 'activePeriod'
      ? activePeriod ? { previousPeriod } : { months: 1 }
      : { months: range === '3months' ? 3 : 6 };
  const previousSpan = comparisonSpan({ from: rangeStart, to: rangeEnd }, comparisonBasis, firstDay);
  const comparisonLabel = !previousSpan
    ? t('reports.noComparison')
    : range === 'activePeriod' && previousPeriod
      ? t('reports.vsPeriod', {
          days: calendarDays(previousSpan.from, previousSpan.to), name: previousPeriod.alias,
        })
      : t('reports.vsPrevious');
  const previousTransactions = previousSpan ? allTransactions.filter((transaction) => {
    const at = new Date(transaction.date);
    return !transaction.adjustment && at >= previousSpan.from && at < addDays(previousSpan.to, 1);
  }) : [];
  const previousExpenses = previousTransactions.filter(item => item.type === 'expense');
  const previousActualIncomeTotal = previousTransactions
    .filter(isActualIncome)
    .reduce((sum, item) => sum + item.amount, 0);
  const previousActualExpense = previousExpenses.reduce(
    (sum, item) => sum + actualExpenseAmount(item), 0,
  );
  const previousNet = previousActualIncomeTotal - previousActualExpense;
  const deltaPercent = (current: number, previous: number) =>
    previous === 0 ? null : ((current - previous) / Math.abs(previous)) * 100;
  // Di atas 1.000% persentase tidak lagi terbaca sebagai ukuran; kelipatan lebih jelas.
  const formatDelta = (value: number) => value >= 1000
    ? t('reports.timesMore', { times: Math.round(value / 100 + 1).toLocaleString(locale) })
    : `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toLocaleString(locale, {
        maximumFractionDigits: 0,
      })}%`;

  // ===== Kebiasaan =====
  const savingsRate = actualIncome > 0 ? Math.round((netCashflow / actualIncome) * 100) : null;
  // Ketahanan dana memakai 30 hari terakhir, bukan rentang yang dipilih: di hari kedua
  // periode, satu kiriman besar membuat dana tampak habis dalam dua hari.
  const monthAgo = addDays(today, -29);
  const recentFrom = firstDay && firstDay > monthAgo ? firstDay : monthAgo;
  const recentDailySpend = Math.round(allTransactions
    .filter(transaction => new Date(transaction.date) >= recentFrom && new Date(transaction.date) < addDays(today, 1))
    .reduce((sum, transaction) => sum + actualExpenseAmount(transaction), 0) / calendarDays(recentFrom, today));
  const runway = runwayDays(dashboard.netLiquidity, recentDailySpend);
  const freeDays = noSpendDays(expenses, countedFrom, rangeEnd);

  // ===== Pola hari dalam seminggu =====
  // Hanya belanja berpola kebiasaan yang dihitung — lihat isHabitualExpense untuk
  // alasannya. Yang dibuang tetap dilaporkan angkanya supaya angkanya tidak misterius.
  const weekdayBudgetOptions = budgets
    .filter(budget => expenses.some(transaction => transaction.budgetId === budget.id))
    .sort((a, b) => a.category.localeCompare(b.category, locale));
  const selectedWeekdayBudgetId = weekdayScope.startsWith('budget:')
    ? weekdayScope.slice('budget:'.length)
    : null;
  const weekdayExpenses = weekdayScope === 'unbudgeted'
    ? expenses.filter(transaction => !transaction.budgetId)
    : selectedWeekdayBudgetId
      ? expenses.filter(transaction => transaction.budgetId === selectedWeekdayBudgetId)
      : splitLargePurchases(expenses.filter(isHabitualExpense)).regular;
  const excludedExpenses = weekdayScope === 'all'
    ? expenses.filter(transaction => !weekdayExpenses.includes(transaction))
    : [];
  const excludedTotal = excludedExpenses.reduce((sum, transaction) => sum + transaction.amount, 0);
  // Diurutkan mulai Senin, sama dengan Kalender. Yang dibandingkan rata-rata per hari:
  // rentang 30 hari bisa memuat lima Sabtu tetapi hanya empat Senin.
  const weekdayStats = weekdayPattern(weekdayExpenses, countedFrom, rangeEnd);
  const weekdays = [...weekdayStats.slice(1), weekdayStats[0]];
  const weekdayPeak = Math.max(...weekdays.map(entry => entry.average), 1);
  const priciestWeekday = weekdays
    .filter(entry => entry.average > 0)
    .sort((a, b) => b.average - a.average)[0];
  const weekendDays = weekdays.filter(entry => entry.weekday === 0 || entry.weekday === 6);
  const workDays = weekdays.filter(entry => entry.weekday > 0 && entry.weekday < 6);
  const averageOf = (entries: typeof weekdays) => {
    const occurrences = entries.reduce((sum, entry) => sum + entry.occurrences, 0);
    const total = entries.reduce((sum, entry) => sum + entry.total, 0);
    return occurrences > 0 ? Math.round(total / occurrences) : null;
  };
  const weekendAverage = averageOf(weekendDays);
  const workdayAverage = averageOf(workDays);

  // ===== Kategori bertingkat =====
  const expenseFlow = flow === 'expense' || flow === 'actualExpense';
  const flowTransactions = flow === 'expense'
    ? expenses
    : flow === 'actualExpense'
      ? actualExpenseTransactions
      : flow === 'actualIncome' ? actualIncomeTransactions : incomeTransactions;
  const flowTotal = flow === 'expense'
    ? spending
    : flow === 'actualExpense'
      ? actualExpense
      : flow === 'actualIncome' ? actualIncome : income;
  const sectors = categoryTree(flowTransactions, t('reports.uncategorized'));
  const previousSectorTotals = new Map<string, number>();
  previousTransactions
    .filter(transaction => flow === 'income'
      ? isIncome(transaction)
      : flow === 'actualIncome'
        ? isActualIncome(transaction)
        : flow === 'actualExpense' ? isActualExpense(transaction) : transaction.type === 'expense')
    .forEach((transaction) => {
      const sector = transactionPath(transaction)[0] ?? t('reports.uncategorized');
      const amount = flow === 'actualExpense' ? actualExpenseAmount(transaction) : transaction.amount;
      previousSectorTotals.set(sector, (previousSectorTotals.get(sector) ?? 0) + amount);
    });
  const shownSectorTotal = sectors.slice(0, 8).reduce((sum, sector) => sum + sector.total, 0);
  const otherSectorTotal = Math.max(0, flowTotal - shownSectorTotal);

  // ===== Kartu kredit =====
  // Posisi tagihan/utang/limit selalu keadaan sekarang (useDashboard); belanja dan
  // pembayaran mengikuti rentang laporan yang dipilih.
  const creditWallets = dashboard.wallets.filter(wallet => wallet.kind === 'credit');
  const creditWalletIds = new Set(creditWallets.map(wallet => wallet.id));
  const creditExpenses = expenses.filter(transaction => creditWalletIds.has(transaction.walletId));
  const creditSpending = creditExpenses.reduce((sum, transaction) => sum + transaction.amount, 0);
  const creditPayments = transfers.filter(transaction =>
    !!transaction.toWalletId && creditWalletIds.has(transaction.toWalletId),
  );
  const creditPaymentsTotal = creditPayments.reduce((sum, transaction) => sum + transaction.amount, 0);
  const walletNames = new Map(dashboard.wallets.map(wallet => [wallet.id, wallet.name]));
  const budgetNames = new Map(budgets.map(budget => [budget.id, budget.category]));

  // ===== Sumber dana =====
  const walletSlices = groupBy(expenses, transaction => transaction.walletId).slice(0, 8);
  const walletPeak = Math.max(...walletSlices.map(slice => slice.total), 1);

  // ===== Realisasi anggaran & proyeksi =====
  const budgetRows = [...activeBudgets].sort((a, b) => b.spent - a.spent);
  const progress = range === 'activePeriod' ? dashboard.progress : null;
  const projected = dashboard.period && progress
    ? forecastBudgetRealization(dashboard.period, today, activeBudgets, periods, budgets, allTransactions)
    : null;

  // Saldo historis direkonstruksi dari likuiditas bersih saat ini dengan membalik delta kas.
  // Belanja kartu tetap −amount; pembayaran kartu adalah transfer sehingga deltanya 0.
  const walletKinds = new Map(dashboard.wallets.map(wallet => [wallet.id, wallet.kind]));
  const deltaOf = (transaction: Transaction) => cashDelta(transaction, walletKinds.get(transaction.walletId));
  const trendTransactions = allTransactions.filter(inSelectedRange);
  const futureCashDelta = allTransactions
    .filter(transaction => new Date(transaction.date) >= rangeEndExclusive)
    .reduce((sum, transaction) => sum + deltaOf(transaction), 0);
  const endBalance = dashboard.netLiquidity - futureCashDelta;
  const openingBalance = endBalance
    - trendTransactions.reduce((sum, transaction) => sum + deltaOf(transaction), 0);
  const trendBuckets = trendBucketsFor(range, countedFrom, rangeEnd, locale);
  const monthlyTrend = range === '3months' || range === '6months';
  const bucketDeltas = new Map(trendBuckets.map(bucket => [bucket.key, 0]));
  trendTransactions.forEach((transaction) => {
    const key = monthlyTrend ? monthKey(transaction.date) : dayKey(transaction.date);
    if (!bucketDeltas.has(key)) return;
    bucketDeltas.set(key, (bucketDeltas.get(key) ?? 0) + deltaOf(transaction));
  });
  let runningBalance = openingBalance;
  const trendBalances = [
    openingBalance,
    ...trendBuckets.map((bucket) => {
      runningBalance += bucketDeltas.get(bucket.key) ?? 0;
      return runningBalance;
    }),
  ];
  const trendChange = endBalance - openingBalance;
  const chartTone = trendChange < 0 ? 'negative' : trendChange === 0 ? 'neutral' : 'positive';
  const chartColor = trendChange < 0 ? '#EF8676' : trendChange === 0 ? '#8AB6F9' : '#5BE9AA';
  const chartTop = 20;
  const chartBottom = 168;
  const rawMin = Math.min(...trendBalances);
  const rawMax = Math.max(...trendBalances);
  const rawSpan = rawMax - rawMin;
  const chartPadding = rawSpan > 0
    ? rawSpan * 0.14
    : Math.max(Math.abs(rawMax) * 0.06, 1);
  const chartMin = rawMin - chartPadding;
  const chartMax = rawMax + chartPadding;
  const chartSpan = Math.max(1, chartMax - chartMin);
  const chartPoints = trendBalances.map((balance, index) => {
    const x = trendBalances.length === 1 ? 320 : (index / (trendBalances.length - 1)) * 640;
    const y = chartTop + ((chartMax - balance) / chartSpan) * (chartBottom - chartTop);
    return { x, y };
  });
  const linePath = chartPoints
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)},${point.y.toFixed(2)}`)
    .join(' ');
  const areaPath = `${linePath} L640,190 L0,190 Z`;
  const lastChartPoint = chartPoints.at(-1) ?? { x: 640, y: chartBottom };
  const axisLabels = sampledAxisLabels(trendBuckets);
  const safeHoveredChartIndex = hoveredChartIndex == null
    ? null
    : Math.min(hoveredChartIndex, chartPoints.length - 1);
  const hoveredChartPoint = safeHoveredChartIndex == null
    ? null
    : chartPoints[safeHoveredChartIndex];
  const hoveredChartBalance = safeHoveredChartIndex == null
    ? null
    : trendBalances[safeHoveredChartIndex];
  const hoveredChartLabel = safeHoveredChartIndex === 0
    ? t('reports.chartOpeningBalance')
    : trendBuckets[(safeHoveredChartIndex ?? 1) - 1]?.label ?? '';
  const pickChartPoint = (clientX: number, bounds: DOMRect) => {
    if (!bounds.width || chartPoints.length === 0) return;
    const position = Math.max(0, Math.min(1, (clientX - bounds.left) / bounds.width));
    setHoveredChartIndex(Math.round(position * (chartPoints.length - 1)));
  };

  const rangeOptions: Array<[Range, string]> = [
    ['daily', t('reports.daily')],
    [
      'activePeriod',
      dashboard.period ? t('reports.activePeriod') : t('reports.thisMonth'),
    ],
    ['3months', t('reports.3months')],
    ['6months', t('reports.6months')],
  ];
  const selectedRangeLabel = range === 'activePeriod' && dashboard.period
    ? dashboard.period.alias
    : rangeOptions.find(([value]) => value === range)?.[1] ?? '';

  const exportCsv = () => {
    const rows = [
      [
        'Tanggal',
        'Hari',
        'Jenis',
        'Jenis pemasukan',
        'Jenis pengeluaran',
        'Dipakai untuk siapa',
        'Sifat',
        'Catatan',
        'Tempat',
        'Kelompok',
        'Kategori',
        'Subkategori',
        'Dompet sumber',
        'Dompet tujuan',
        'Anggaran',
        'Tenor cicilan (bulan)',
        'Cicilan yang sudah lunas',
        'Jumlah',
        'Dampak saldo',
        'Dampak arus kas riil',
      ],
      ...transactions.map((transaction) => {
        const path = transaction.labels[0] ? categoryPath(transaction.labels[0]) : [];
        const at = new Date(transaction.date);
        return [
          at.toLocaleDateString('id-ID'),
          weekdayLabel(at.getDay(), 'id-ID', true),
          transaction.type === 'income' ? 'Pemasukan' : transaction.type === 'expense' ? 'Pengeluaran' : 'Transfer',
          transaction.type === 'income'
            ? isActualIncome(transaction) ? 'Pemasukan riil' : 'Pelunasan piutang'
            : '',
          transaction.type === 'expense'
            ? actualExpenseAmount(transaction) > 0 ? 'Pengeluaran riil' : 'Piutang'
            : transaction.type === 'transfer' ? 'Transfer' : '',
          transaction.type === 'expense' && !transaction.isReceivable
            ? benefitScopeOf(transaction) === 'shared'
              ? 'Dipakai bersama'
              : benefitScopeOf(transaction) === 'other' ? 'Untuk orang lain' : 'Diri sendiri'
            : '',
          transaction.nature === 'unexpected' ? 'tak terduga' : 'terencana',
          transaction.note || '',
          transaction.merchant || '',
          path[0] || '',
          path[1] || '',
          path[2] || '',
          walletNames.get(transaction.walletId) || '',
          transaction.toWalletId ? walletNames.get(transaction.toWalletId) || '' : '',
          transaction.budgetId ? budgetNames.get(transaction.budgetId) || '' : '',
          transaction.installmentTenorMonths ? String(transaction.installmentTenorMonths) : '',
          transaction.installmentTenorMonths ? String(transaction.installmentPaidMonths ?? 0) : '',
          String(transaction.amount),
          String(deltaOf(transaction)),
          String(realCashflowDelta(transaction)),
        ];
      }),
    ];
    const csv = rows
      .map(row => row.map(cell => `"${cell.replaceAll('"', '""')}"`).join(','))
      .join('\n');
    const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `laporan-keuangan-${dayKey(rangeStart)}-${dayKey(rangeEnd)}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    ui.notify(t('reports.exported'));
  };

  const reportSections = (
    <div className="report-section-switch" role="group" aria-label={t('reports.sectionLabel')}>
      <button type="button" aria-pressed={section === 'overview'}
        className={section === 'overview' ? 'on' : ''} onClick={() => setSection('overview')}>
        {t('reports.sectionOverview')}
      </button>
      <button type="button" aria-pressed={section === 'patterns'}
        className={section === 'patterns' ? 'on' : ''} onClick={() => setSection('patterns')}>
        {t('reports.sectionPatterns')}
      </button>
    </div>
  );

  if (section === 'patterns') return (
    <>
      <div className="report-top">{reportSections}</div>
      <PeriodPatternsScreen patterns={periodPatterns(periods, allTransactions, budgets)}
        loading={transactionsLoading || budgetsLoading || periodsLoading} />
    </>
  );

  const transactionList = (rows: Transaction[], className: string) => (
    <div className={`${className} budget-transactions`}>
      {rows.length === 0 ? (
        <span className="budget-transactions-empty">{t('reports.noData')}</span>
      ) : rows.map((transaction) => {
        const category = transactionPath(transaction).at(-1) ?? t('reports.uncategorized');
        const name = transaction.merchant || transaction.note || category;
        const incoming = transaction.type === 'income';
        return (
          <button
            type="button"
            className="budget-transaction"
            key={transaction.id}
            onClick={() => ui.openItem(name, 'transaksi', transaction.id)}
          >
            <span>
              <b>{name}</b>
              <small>
                {new Date(transaction.date).toLocaleDateString(locale, {
                  day: 'numeric', month: 'short', year: 'numeric',
                })} · {category}
              </small>
            </span>
            <b className={incoming ? 'positive' : 'negative'}>{incoming ? '+' : '−'}{money.fmt(transaction.amount)}</b>
          </button>
        );
      })}
    </div>
  );

  return (
    <>
      <div className="report-top">
        {reportSections}
        <button className="addg" onClick={exportCsv}><Download />{t('reports.export')}</button>
      </div>
      <div className="report-range" role="group" aria-label={t('reports.rangeLabel')}>
        {rangeOptions.map(([value, label]) => (
          <button type="button" key={value} aria-pressed={range === value}
            className={range === value ? 'on' : ''} onClick={() => setRange(value)}>
            {label}
          </button>
        ))}
      </div>

      {/* ===== Ringkasan riil ===== */}
      <div className="sec first">
        <span className="t">{selectedRangeLabel}</span>
        <span className="daily-avg">{comparisonLabel}</span>
      </div>
      <div className="report-stats">
        {([
          ['in', t('reports.actualIncome'), actualIncome, previousActualIncomeTotal, true],
          ['out', t('reports.actualExpense'), actualExpense, previousActualExpense, false],
          [netCashflow < 0 ? 'out' : 'net', t('reports.realNet'), netCashflow, previousNet, true],
        ] as Array<[string, string, number, number, boolean]>).map(([kind, label, current, previous, higherIsBetter]) => {
          const signed = higherIsBetter && kind !== 'in';
          const show = (value: number) => signed ? money.fmtSigned(value) : money.fmt(value);
          const change = previousSpan ? deltaPercent(current, previous) : null;
          // Naiknya pengeluaran bukan kabar baik, naiknya pemasukan iya: warnanya
          // mengikuti maknanya, bukan arah angkanya.
          const tone = !change ? 'flat' : (change > 0) === higherIsBetter ? 'down' : 'up';
          return (
            <div className={`report-stat ${kind}`} key={label}>
              <span>{label}</span>
              <b>{show(current)}</b>
              {previousSpan && <small>{t('reports.previousValue', { amount: show(previous) })}</small>}
              {change != null && <em className={tone}>{formatDelta(change)}</em>}
            </div>
          );
        })}
      </div>
      <p className="report-note">{t('reports.realDefinition')}</p>

      {/* ===== Rincian per kelompok ===== */}
      <div className="sec">
        <span className="t">{t('reports.sectorBreakdown')}</span>
        <span className="daily-avg">{t('reports.sectorHint')}</span>
      </div>
      <div className="flow-toggle" role="group" aria-label={t('reports.sectorBreakdown')}>
        {([['actualExpense', t('reports.actualExpense')], ['actualIncome', t('reports.actualIncome')], ['expense', t('reports.expenseWithReceivables')], ['income', t('reports.incomeWithRepayments')]] as Array<[Flow, string]>)
          .map(([value, label]) => (
            <button
              type="button"
              key={value}
              aria-pressed={flow === value}
              className={flow === value ? 'on' : ''}
              onClick={() => { setFlow(value); setOpenSector(null); }}
            >
              {label}
            </button>
          ))}
      </div>
      <div className="category-report-card">
        {sectors.length === 0 ? (
          <div className="saving-empty">
            {expenseFlow ? t('reports.noData') : t('reports.noIncomeData')}
          </div>
        ) : (
          <>
            <div className="report-total">
              <span>{t('reports.txTotal', { count: flowTransactions.length })}</span>
              <b>{money.fmt(flowTotal)}</b>
            </div>
            <div className="category-distribution" aria-label={t('reports.categoryDistribution')}>
              {sectors.slice(0, 8).map((sector, index) => (
                <i
                  key={sector.name}
                  style={{
                    width: `${flowTotal ? (sector.total / flowTotal) * 100 : 0}%`,
                    background: CATEGORY_COLORS[index % CATEGORY_COLORS.length],
                  }}
                  title={`${sector.name}: ${money.fmt(sector.total)}`}
                />
              ))}
              {otherSectorTotal > 0 && (
                <i
                  className="other"
                  style={{ width: `${(otherSectorTotal / flowTotal) * 100}%` }}
                  title={`${t('reports.otherCategories')}: ${money.fmt(otherSectorTotal)}`}
                />
              )}
            </div>
            <div className="sector-list">
              {sectors.map((sector, index) => {
                const color = CATEGORY_COLORS[index % CATEGORY_COLORS.length];
                const share = flowTotal ? Math.round((sector.total / flowTotal) * 100) : 0;
                const change = deltaPercent(sector.total, previousSectorTotals.get(sector.name) ?? 0);
                // Untuk pengeluaran, naik itu buruk; untuk pemasukan sebaliknya.
                const tone = change == null
                  ? 'new'
                  : change === 0
                    ? 'flat'
                    : (change > 0) === !expenseFlow ? 'down' : 'up';
                const sectorTransactions = flowTransactions
                  .filter(transaction => (transactionPath(transaction)[0] ?? t('reports.uncategorized')) === sector.name)
                  .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
                // Piutang tidak memiliki turunan kategori, tetapi detail transaksinya
                // tetap perlu dapat dibuka agar nominal totalnya bisa ditelusuri.
                const expandable = sector.children.length > 0 || sectorTransactions.length > 0;
                const open = expandable && openSector === sector.name;
                return (
                  <div className={`sector${open ? ' open' : ''}`} key={sector.name}>
                    <button
                      type="button"
                      className="sector-head"
                      aria-expanded={expandable ? open : undefined}
                      onClick={() => expandable && setOpenSector(open ? null : sector.name)}
                    >
                      <span className="sector-main">
                        <span className="category-report-head">
                          <b><i style={{ background: color }} />{sector.name}</b>
                          <strong>{money.fmt(sector.total)}</strong>
                        </span>
                        <span className="category-report-meta">
                          <span>{share}% · {t('reports.txTotal', { count: sector.count })}</span>
                          {previousSpan && (
                            <em className={tone}>{change == null ? t('reports.newCategory') : formatDelta(change)}</em>
                          )}
                        </span>
                        <span className="category-share-bar">
                          <i style={{ width: `${share}%`, background: color }} />
                        </span>
                      </span>
                      {expandable && <Chevron className="sector-caret" />}
                    </button>
                    {open && sector.children.length > 0 && (
                      <div className="sector-children">
                        {sector.children.map((child) => (
                          <div className="sector-child" key={child.name}>
                            <div className="sector-child-head">
                              <b>{child.name}</b>
                              <span>{money.fmt(child.total)}</span>
                            </div>
                            <div className="sector-child-bar">
                              <i style={{ width: `${sector.total ? (child.total / sector.total) * 100 : 0}%`, background: color }} />
                            </div>
                            <div className="sector-child-meta">
                              {sector.total ? Math.round((child.total / sector.total) * 100) : 0}% · {t('reports.txTotal', { count: child.count })}
                            </div>
                            {child.children.length > 0 && (
                              <div className="sector-leaves">
                                {child.children.map(leaf => (
                                  <div key={leaf.name}>
                                    <span>{leaf.name}</span>
                                    <b>{money.fmt(leaf.total)}</b>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                    {open && sector.children.length === 0 && transactionList(sectorTransactions, 'sector-transactions')}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* ===== Pemakaian anggaran =====
          Anggaran selalu milik periode berjalan, jadi hanya tampil di rentang itu. */}
      {range === 'activePeriod' && budgetRows.length > 0 && (
        <>
          <div className="sec">
            <span className="t">{t('reports.budgetRealization')}</span>
            <span className="daily-avg">{t('reports.budgetUsage', { percent: budgetUsage })}</span>
          </div>
          <div className="breakdown-card">
            <div className="report-total">
              <span>{t('reports.budgetOf', { amount: money.fmt(totalBudget) })}</span>
              <b>{money.fmt(usedBudget)}</b>
            </div>
            {projected != null && (
              <div className={`projection-note${projected.total > totalBudget && totalBudget > 0 ? ' over' : ''}`}>
                <span>{t('reports.projection')}</span>
                <b>{money.fmt(projected.total)}</b>
                <small>{projected.historicalCategories > 0
                  ? t('reports.projectionHistory', { periods: projected.historicalPeriods })
                  : t('reports.projectionBudgetFallback')}</small>
              </div>
            )}
            {budgetRows.map((budget) => {
              const usage = budget.allocated
                ? Math.round((budget.spent / budget.allocated) * 100)
                : 0;
              return (
                <div className="breakdown-row" key={budget.id}>
                  <div className="breakdown-head">
                    <b>{budget.category}</b>
                    <strong>{money.fmt(budget.spent)}</strong>
                  </div>
                  <div className="breakdown-bar">
                    <i
                      className={budget.over ? 'over' : ''}
                      style={{ width: `${Math.min(100, usage)}%` }}
                    />
                  </div>
                  <div className="breakdown-meta">
                    {usage}% ·{' '}
                    {budget.over
                      ? t('reports.budgetOver', { amount: money.fmt(-budget.remaining) })
                      : t('reports.budgetLeft', { amount: money.fmt(budget.remaining) })}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ===== Dipakai untuk siapa ===== */}
      {actualExpense > 0 && (
        <>
          <div className="sec"><span className="t">{t('reports.benefitSummary')}</span></div>
          <div className="benefit-card">
            <div className="benefit-stack" aria-hidden="true">
              {benefitRows.filter((row) => row.total > 0).map((row) => (
                <i key={row.scope} style={{ width: `${(row.total / actualExpense) * 100}%`, background: row.color }} />
              ))}
            </div>
            <div className="benefit-rows">
              {benefitRows.map((row) => (
                <div className="benefit-row" key={row.scope}>
                  <span><i style={{ background: row.color }} />{row.label}</span>
                  <b>{money.fmt(row.total)}</b>
                  <small>{Math.round((row.total / actualExpense) * 100)}%</small>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {/* ===== Tren saldo ===== */}
      <div className="sec">
        <span className="t">{t('reports.balanceTrend')}</span>
        <span className="daily-avg">{t('reports.balanceTrendNote')}</span>
      </div>
      <div className="chart-card">
        <div className="ct">
          <div className="cv">{money.fmtSigned(endBalance)}</div>
          <div className={`cd ${chartTone}`}><TrendUp />{money.fmtSigned(trendChange)}</div>
        </div>
        <div className="chart">
          {hoveredChartPoint && hoveredChartBalance != null && (
            <div
              className={`chart-tooltip${safeHoveredChartIndex === 0 ? ' at-start' : safeHoveredChartIndex === chartPoints.length - 1 ? ' at-end' : ''}`}
              style={{ left: `${(hoveredChartPoint.x / 640) * 100}%`, top: `${(hoveredChartPoint.y / 190) * 100}%` }}
              role="status"
            >
              <span>{hoveredChartLabel}</span>
              <b>{money.fmtSigned(hoveredChartBalance)}</b>
            </div>
          )}
          <svg
            viewBox="0 0 640 190"
            preserveAspectRatio="none"
            role="img"
            onPointerMove={(event) => pickChartPoint(event.clientX, event.currentTarget.getBoundingClientRect())}
            onPointerLeave={() => setHoveredChartIndex(null)}
            onPointerDown={(event) => pickChartPoint(event.clientX, event.currentTarget.getBoundingClientRect())}
            aria-label={`${t('reports.balanceTrend')}: ${money.fmtSigned(openingBalance)} → ${money.fmtSigned(endBalance)}`}
          >
            <defs>
              <linearGradient id="balance-area" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor={chartColor} stopOpacity=".38" />
                <stop offset="1" stopColor={chartColor} stopOpacity="0" />
              </linearGradient>
            </defs>
            {[35, 75, 115, 155].map(y => (
              <line key={y} x1="0" y1={y} x2="640" y2={y} stroke="var(--line)" />
            ))}
            <path d={areaPath} fill="url(#balance-area)" />
            <path
              d={linePath}
              fill="none"
              stroke={chartColor}
              strokeWidth={3}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx={lastChartPoint.x} cy={lastChartPoint.y} r="6" fill={chartColor} />
            {hoveredChartPoint && (
              <g className="chart-hover-point">
                <line x1={hoveredChartPoint.x} y1="20" x2={hoveredChartPoint.x} y2="170" />
                <circle cx={hoveredChartPoint.x} cy={hoveredChartPoint.y} r="6" fill="var(--surface)" stroke={chartColor} strokeWidth="3" />
              </g>
            )}
          </svg>
        </div>
        <div className="chart-axis">
          <span>{t('reports.chartStart')}</span>
          {axisLabels.map(label => <span key={label.key}>{label.label}</span>)}
        </div>
      </div>

      {/* ===== Kebiasaan ===== */}
      <div className="sec"><span className="t">{t('reports.cashflowHealth')}</span></div>
      <div className="health-card">
        <div className="health-grid">
          <div>
            <span>{t('reports.dailyBurn')}</span>
            <b>{money.fmt(dailyAverage)}</b>
          </div>
          <div>
            <span>{t('reports.noSpendDays')}</span>
            <b>{t('reports.noSpendValue', { days: freeDays, total: countedDays })}</b>
          </div>
          <div className={savingsRate != null && savingsRate < 0 ? 'negative' : ''}>
            <span>{t('reports.savingsRate')}</span>
            <b>{savingsRate == null ? '—' : `${savingsRate}%`}</b>
          </div>
          <div>
            <span>{t('reports.runway')}</span>
            <b>{runway == null ? '—' : t('reports.runwayValue', { days: runway })}</b>
          </div>
        </div>
        <p className="report-note">{t('reports.runwayNote', { amount: money.fmt(recentDailySpend) })}</p>
      </div>

      {/* ===== Pola hari dalam seminggu ===== */}
      <div className="sec">
        <span className="t">{t('reports.weekdayPattern')}</span>
        <span className="daily-avg">{t('reports.weekdayAverageNote')}</span>
      </div>
      <div className="weekday-card">
        <label className="weekday-filter">
          <select
            aria-label={t('reports.weekdayFilterLabel')}
            value={weekdayScope}
            onChange={(event) => {
              setWeekdayScope(event.target.value);
              setOpenWeekday(null);
            }}
          >
            <option value="all">{t('reports.weekdayFilterAll')}</option>
            <option value="unbudgeted">{t('reports.weekdayFilterUnbudgeted')}</option>
            {weekdayBudgetOptions.map(budget => (
              <option value={`budget:${budget.id}`} key={budget.id}>
                {t('reports.weekdayFilterBudget', { name: budget.category })}
              </option>
            ))}
          </select>
          <Chevron />
        </label>
        {weekdayExpenses.length === 0 ? (
          <div className="saving-empty">{t('reports.noData')}</div>
        ) : (
          <>
            <div className="weekday-rows">
              {weekdays.map((entry) => {
                const peak = priciestWeekday?.weekday === entry.weekday;
                const isOpen = openWeekday === entry.weekday;
                const dayTransactions = weekdayExpenses
                  .filter(transaction => new Date(transaction.date).getDay() === entry.weekday)
                  .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
                return (
                  <div className={`weekday-group${peak ? ' peak' : ''}${isOpen ? ' open' : ''}`} key={entry.weekday}>
                    <button
                      type="button"
                      className="weekday-row"
                      onClick={() => setOpenWeekday(isOpen ? null : entry.weekday)}
                      aria-expanded={isOpen}
                    >
                      <span className="weekday-name">{weekdayLabel(entry.weekday, locale, true)}</span>
                      <span className="weekday-bar">
                        {/* Nol tidak boleh menyisakan isi apa pun: min-width pada .weekday-bar i
                            membuat 0 tetap tampil sebagai secuil garis, dan itu membantah
                            angka "Rp 0" di sebelahnya. */}
                        {entry.average > 0 && (
                          <i style={{ width: `${(entry.average / weekdayPeak) * 100}%` }} />
                        )}
                      </span>
                      <span className="weekday-value">{entry.occurrences > 0 ? money.fmt(entry.average) : '—'}</span>
                      <Chevron className="weekday-caret" />
                    </button>
                    {isOpen && transactionList(dayTransactions, 'weekday-details')}
                  </div>
                );
              })}
            </div>
            <div className="weekday-summary">
              <div><span>{t('reports.workdays')}</span><b>{workdayAverage == null ? '—' : money.fmt(workdayAverage)}</b></div>
              <div><span>{t('reports.weekend')}</span><b>{weekendAverage == null ? '—' : money.fmt(weekendAverage)}</b></div>
            </div>
          </>
        )}
        {excludedExpenses.length > 0 && (
          <p className="report-note">
            {t('reports.weekdayExcluded', { count: excludedExpenses.length })} · {money.fmt(excludedTotal)}
            <br />{t('reports.weekdayExcludedWhat')}
          </p>
        )}
      </div>

      <div className="report-columns">
        {/* ===== Sumber dana ===== */}
        <div>
          <div className="sec"><span className="t">{t('reports.walletBreakdown')}</span></div>
          <div className="breakdown-card">
            {walletSlices.length === 0 ? (
              <div className="saving-empty">{t('reports.noData')}</div>
            ) : walletSlices.map((slice) => (
              <div className="breakdown-row" key={slice.key}>
                <div className="breakdown-head">
                  <b>{walletNames.get(slice.key) ?? t('reports.uncategorized')}</b>
                  <strong>{money.fmt(slice.total)}</strong>
                </div>
                <div className="breakdown-bar">
                  <i style={{ width: `${(slice.total / walletPeak) * 100}%` }} />
                </div>
                <div className="breakdown-meta">
                  {spending ? Math.round((slice.total / spending) * 100) : 0}% · {t('reports.txTotal', { count: slice.count })}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div>
          {/* ===== Kartu kredit ===== */}
          {creditWallets.length > 0 && (
            <>
              <div className="sec"><span className="t">{t('reports.creditInsights')}</span></div>
              <div className="report-lines">
                <div><span>{t('home.cardBill')}</span><b>{money.fmt(dashboard.card.bill)}</b></div>
                <div><span>{t('reports.creditSpending')}</span><b>{money.fmt(creditSpending)}</b></div>
                <div><span>{t('reports.creditPayments')}</span><b>{money.fmt(creditPaymentsTotal)}</b></div>
                <div><span>{t('reports.creditUnbilled')}</span><b>{money.fmt(dashboard.card.installmentUnbilled)}</b></div>
                <div><span>{t('wallets.cardAvailable')}</span><b>{money.fmt(dashboard.card.available)}</b></div>
              </div>
            </>
          )}

          {/* ===== Semua uang masuk & keluar ===== */}
          <div className="sec">
            <span className="t">{t('reports.recordedFlow')}</span>
            <span className="daily-avg">{t('reports.grossFlowDefinition')}</span>
          </div>
          <div className="report-lines">
            <div><span>{t('reports.grossIn')}</span><b>{money.fmt(cashIn)}</b></div>
            <div><span>{t('reports.grossOut')}</span><b>{money.fmt(cashOut)}</b></div>
          </div>
        </div>
      </div>
    </>
  );
}
