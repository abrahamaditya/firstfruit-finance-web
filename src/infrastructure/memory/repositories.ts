import { Repository, DataRepositories } from '../../core/ports/repositories';
import * as seed from '../seed';
import { addDays, dayKey } from '../../core/domain/calendar';
import { installmentCarryNote, installmentChargesBetween } from '../../core/domain/credit-card';

// In-memory repository — lets the app run with sample data, no Firebase required.
class MemoryRepo<T extends { id: string }> implements Repository<T> {
  private items: T[];
  constructor(initial: T[]) { this.items = [...initial]; }
  async list() { return [...this.items]; }
  async get(id: string) { return this.items.find(i => i.id === id) ?? null; }
  async create(item: Omit<T, 'id'>) { const created = { ...item, id: 'id_' + Math.random().toString(36).slice(2, 9) } as T; this.items.push(created); return created; }
  async update(id: string, patch: Partial<T>) { this.items = this.items.map(i => i.id === id ? { ...i, ...patch } : i); return (await this.get(id))!; }
  async remove(id: string) { this.items = this.items.filter(i => i.id !== id); }
}

export function createMemoryRepositories(): DataRepositories {
  const wallets = new MemoryRepo(seed.seedWallets);
  const transactions = new MemoryRepo(seed.seedTransactions);
  const budgets = new MemoryRepo(seed.seedBudgets);
  const periods = new MemoryRepo(seed.seedPeriods);
  const subscriptions = new MemoryRepo(seed.seedSubscriptions);
  const receivables = new MemoryRepo(seed.seedReceivables);
  const plans = new MemoryRepo(seed.seedPlans);
  const savings = new MemoryRepo(seed.seedSavings);
  const reminders = new MemoryRepo(seed.seedReminders);
  // Setelah periode berganti, saldo kartu akhir ditambah angsuran cicilan yang jatuh tempo
  // di periode yang ditutup menjadi tagihan pembuka periode baru (sama dengan Supabase).
  const carryCreditBills = async () => {
    const allPeriods = await periods.list();
    const opened = allPeriods.find((period) => period.status === 'open');
    const closed = opened && allPeriods
      .filter((period) => period.status === 'closed' && dayKey(period.end) < dayKey(opened.start))
      .sort((a, b) => dayKey(b.end).localeCompare(dayKey(a.end)))[0];
    const installments = (await transactions.list()).filter((transaction) => transaction.installmentTenorMonths != null);
    const creditWallets = (await wallets.list()).filter((wallet) => wallet.kind === 'credit');
    await Promise.all(creditWallets.map((wallet) => {
      const charges = opened && closed
        ? installmentChargesBetween(
          installments, wallet.id, dayKey(closed.start), dayKey(addDays(new Date(opened.start), -1)),
        )
        : 0;
      const bill = Math.max(0, wallet.balance) + charges;
      return wallets.update(wallet.id, { balance: bill, previousPeriodBill: bill });
    }));
  };
  return {
    wallets,
    transactions,
    installments: {
      async list() {
        return (await transactions.list()).filter((transaction) => transaction.installmentTenorMonths != null);
      },
    },
    budgets,
    periods: {
      list: () => periods.list(),
      get: (id) => periods.get(id),
      create: (item) => periods.create(item),
      update: (id, patch) => periods.update(id, patch),
      async remove(id) {
        const draft = await periods.get(id);
        if (!draft || draft.status !== 'draft') throw new Error('Hanya draf yang bisa dihapus');
        const periodBudgets = (await budgets.list()).filter((budget) => budget.periodId === id);
        await Promise.all(periodBudgets.map((budget) => budgets.remove(budget.id)));
        await periods.remove(id);
      },
    },
    subscriptions,
    receivables: {
      list: () => receivables.list(),
      get: (id) => receivables.get(id),
      create: (item) => receivables.create(item),
      update: (id, patch) => receivables.update(id, patch),
      // Sama dengan `delete_receivable`: transaksinya tetap, sisanya jadi pengeluaran.
      async remove(id) {
        const receivable = await receivables.get(id);
        if (!receivable || receivable.settled) throw new Error('Piutang ini sudah lunas atau dihapus');
        const paid = receivable.paid ?? 0;
        const source = receivable.sourceTransactionId
          ? await transactions.get(receivable.sourceTransactionId)
          : null;
        if (source?.owedAmount) {
          await transactions.update(source.id, {
            owedAmount: paid || undefined,
            isReceivable: paid > 0 || undefined,
            ...(source.owedAmount === source.amount
              ? { labels: ['Giving', 'Social'], benefitScope: 'other' as const }
              : {}),
          });
        }
        if (source && paid > 0) {
          await receivables.update(id, { amount: paid, settled: true, status: 'settled' });
        } else {
          await receivables.remove(id);
        }
      },
    },
    plans,
    savings,
    reminders,
    commands: {
      async createPeriod(options) {
        const activePeriod = (await periods.list()).find((period) => period.status === 'open');
        if (options.closeCurrent && activePeriod && +new Date(options.start) <= +new Date(activePeriod.end)) {
          throw new Error('Periode baru harus dimulai setelah periode berjalan selesai');
        }
        const created = await periods.create({
          alias: options.alias,
          start: options.start,
          end: options.end,
          closed: false,
          status: activePeriod ? 'draft' : 'open',
        });
        const selected = new Set(options.budgetIds ?? []);
        const templates = (await budgets.list()).filter((budget) => selected.has(budget.id));
        await Promise.all(templates.map(({ category, allocated }) => budgets.create({
          category,
          allocated,
          spent: 0,
          periodId: created.id,
        })));
        if (options.closeCurrent && activePeriod) {
          await periods.update(activePeriod.id, { closed: true, status: 'closed' });
          await periods.update(created.id, { closed: false, status: 'open' });
          await carryCreditBills();
        }
        return created.id;
      },
      async openPeriod(periodId) {
        const target = await periods.get(periodId);
        if (!target || target.status !== 'draft') throw new Error('Draf ini sudah dibuka atau dihapus');
        const hasOpen = (await periods.list()).some((period) => period.status === 'open');
        if (hasOpen) throw new Error('Tutup dulu periode yang sedang berjalan');
        const overlapsArchive = (await periods.list()).some((period) =>
          period.status === 'closed'
          && +new Date(period.start) <= +new Date(target.end)
          && +new Date(period.end) >= +new Date(target.start),
        );
        if (overlapsArchive) throw new Error('Tanggal draf bertabrakan dengan periode yang sudah ditutup');
        await periods.update(periodId, { closed: false, status: 'open' });
        await carryCreditBills();
      },
      async closePeriod(periodId, options) {
        const closed = await periods.get(periodId);
        if (options.targetDraftId) {
          const draft = await periods.get(options.targetDraftId);
          if (!closed || !draft || draft.status !== 'draft' || +new Date(draft.start) <= +new Date(closed.end)) {
            throw new Error('Draf harus dimulai setelah periode ini');
          }
          await periods.update(periodId, { closed: true, status: 'closed' });
          await periods.update(draft.id, { closed: false, status: 'open' });
          await carryCreditBills();
          const selected = new Set(options.budgetIds ?? []);
          const sourceBudgets = (await budgets.list()).filter((budget) =>
            budget.periodId === periodId && selected.has(budget.id),
          );
          for (const source of sourceBudgets) {
            const existing = (await budgets.list()).find((budget) =>
              budget.periodId === draft.id && budget.category === source.category,
            );
            if (existing) {
              await budgets.update(existing.id, { allocated: source.allocated, spent: 0 });
            } else {
              await budgets.create({
                category: source.category,
                allocated: source.allocated,
                spent: 0,
                periodId: draft.id,
              });
            }
          }
          return draft.id;
        }
        await periods.update(periodId, { closed: true, status: 'closed' });
        if (!options.createNext) return null;
        const start = closed ? new Date(closed.end) : new Date();
        start.setDate(start.getDate() + 1);
        const end = new Date(start);
        end.setMonth(end.getMonth() + 1);
        end.setDate(end.getDate() - 1);
        const next = await periods.create({
          alias: options.nextAlias || 'Periode berikutnya',
          start: start.toISOString(),
          end: end.toISOString(),
          closed: false,
          status: 'open',
        });
        await carryCreditBills();
        const selected = options.budgetIds ? new Set(options.budgetIds) : null;
        const sourceBudgets = (await budgets.list()).filter((budget) =>
          budget.periodId === periodId && (!selected || selected.has(budget.id)),
        );
        await Promise.all(sourceBudgets.map(({ category, allocated }) => budgets.create({
          category,
          allocated,
          spent: 0,
          periodId: next.id,
        })));
        return next.id;
      },
      async adjustSaving(savingId, amount, action) {
        const goal = await savings.get(savingId);
        if (!goal) throw new Error('Tabungan tidak ditemukan');
        await savings.update(savingId, {
          balance: action === 'reserve' ? goal.balance + amount : goal.balance - amount,
        });
      },
      async settleReceivable(receivableId, options) {
        const item = await receivables.get(receivableId);
        if (!item) throw new Error('Piutang tidak ditemukan');
        await receivables.update(receivableId, {
          settled: true,
          paid: item.amount,
          settledAt: options?.occurredAt ?? new Date().toISOString(),
        });
      },
      async markReminderDone(reminderId, done) {
        await reminders.update(reminderId, { done });
      },
      async archiveWallet(walletId) {
        await wallets.remove(walletId);
      },
      async billInstallmentCharges(walletId, charges) {
        const wallet = await wallets.get(walletId);
        if (!wallet) throw new Error('Kartu tidak ditemukan');
        const total = charges.reduce((sum, charge) => sum + charge.amount, 0);
        await wallets.update(walletId, {
          balance: Math.max(0, wallet.balance) + total,
          previousPeriodBill: (wallet.previousPeriodBill ?? Math.max(0, wallet.balance)) + total,
        });
        // Penanda yang sama dengan Supabase agar angsurannya tidak ditawarkan lagi.
        await Promise.all(charges.map((charge) => transactions.create({
          type: 'income', nature: 'fixed', amount: charge.amount, walletId, labels: [],
          adjustment: true, note: installmentCarryNote(charge.periodAlias), date: new Date().toISOString(),
        })));
      },
      async finalizeSplitBill() {
        return 'split_' + Math.random().toString(36).slice(2, 9);
      },
    },
  };
}
