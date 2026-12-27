'use client';

import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  Budget,
  BudgetPeriod,
  Plan,
  Receivable,
  Reminder,
  Saving,
  Subscription,
  Transaction,
  Wallet,
} from '../../core/domain/types';
import type { DataRepositories, Repository } from '../../core/ports/repositories';
import { categoryPath, RECEIVABLE_SETTLEMENT_CATEGORY } from '../../core/domain/categories';
import { transactionEditMode } from '../../core/domain/transaction-edit';
import { CREDIT_CARD_PAYMENT_TAG } from '../../core/domain/transaction-tags';
import { addDays, dayKey } from '../../core/domain/calendar';
import { installmentCarryNote, installmentChargesBetween } from '../../core/domain/credit-card';
import { walletProduct } from '../../core/wallet-products';
import { describeDbError } from './error-messages';

type DbRow = Record<string, any>;

const idempotencyKey = () => crypto.randomUUID();
const amount = (value: unknown) => Number(value ?? 0);

function throwIfError(error: { message: string } | null, context: string) {
  if (error) throw new Error(describeDbError(context, error.message));
}

function transactionNature(value: string): Transaction['nature'] {
  return value === 'unexpected' || value === 'non_recurring' ? 'unexpected' : 'fixed';
}

function dbNature(item: Pick<Transaction, 'type' | 'nature'>) {
  if (item.nature === 'unexpected') return 'unexpected';
  return item.type === 'income' ? 'recurring' : 'planned';
}

const allocationPayload = (item: Pick<Transaction, 'creditPaymentInstallments'>) =>
  (item.creditPaymentInstallments ?? []).map((allocation) => ({
    installment_transaction_id: allocation.installmentTransactionId,
    installments_paid: allocation.installmentsPaid,
  }));

const allocationKey = (item: Pick<Transaction, 'creditPaymentInstallments'>) =>
  (item.creditPaymentInstallments ?? [])
    .map((allocation) => `${allocation.installmentTransactionId}:${allocation.installmentsPaid}`)
    .sort()
    .join();

function mapWallet(row: DbRow): Wallet {
  // Nama dari katalog produk mengikuti penulisan katalog, termasuk dompet yang dibuat
  // saat penulisannya masih berbeda.
  const productName = walletProduct(row.medium, row.institution_name ?? undefined)?.label;
  return {
    id: row.id,
    name: productName?.toLowerCase() === String(row.name).toLowerCase() ? productName! : row.name,
    kind: row.wallet_class === 'liability' ? 'credit' : 'debit',
    medium: row.medium,
    bank: row.institution_name ?? undefined,
    last4: row.last4 ?? undefined,
    phone: row.phone_masked ?? undefined,
    cardNetwork: row.card_network ?? undefined,
    balance: amount(row.current_balance_minor),
    creditLimit: row.credit_limit_minor == null ? undefined : amount(row.credit_limit_minor),
    previousPeriodBill: row.previous_period_bill_minor == null
      ? undefined
      : amount(row.previous_period_bill_minor),
  };
}

function mapTransaction(row: DbRow): Transaction {
  const rawType = row.type as string;
  const type: Transaction['type'] =
    rawType === 'credit_payment' ? 'transfer'
      : rawType === 'adjustment' && row.adjustment_effect === 'decrease' ? 'expense'
        : rawType === 'adjustment' ? 'income'
        : rawType as Transaction['type'];
  return {
    id: row.id,
    type,
    nature: transactionNature(row.nature),
    amount: amount(row.amount_minor),
    periodId: row.period_id ?? undefined,
    walletId: row.wallet_id,
    toWalletId: row.to_wallet_id ?? undefined,
    labels: row.category_name
      ? categoryPath(row.category_name, type === 'income' ? 'income' : 'expense')
      : [],
    merchant: row.merchant ?? undefined,
    budgetId: row.budget_id ?? undefined,
    benefitScope: row.benefit_scope === 'self' || row.benefit_scope === 'shared' || row.benefit_scope === 'other'
      ? row.benefit_scope
      : undefined,
    installmentTenorMonths: row.installment_tenor_months == null
      ? undefined
      : amount(row.installment_tenor_months),
    installmentPaidMonths: row.installment_paid_months == null
      ? undefined
      : amount(row.installment_paid_months),
    installmentInitialPaidMonths: row.installment_initial_paid_months == null
      ? undefined
      : amount(row.installment_initial_paid_months),
    installmentItemTotal: row.installment_item_total_minor == null
      ? undefined
      : amount(row.installment_item_total_minor),
    installmentInterestTotal: row.installment_interest_total_minor == null
      ? undefined
      : amount(row.installment_interest_total_minor),
    installmentPricingMode: row.installment_pricing_mode === 'item_total' ? 'item_total'
      : row.installment_pricing_mode === 'monthly' ? 'monthly' : undefined,
    settlesReceivableId: row.settles_receivable_id ?? undefined,
    adjustment: rawType === 'adjustment',
    adjustmentReason: rawType === 'adjustment' ? row.note ?? undefined : undefined,
    note: row.note ?? undefined,
    recipient: row.recipient ?? undefined,
    isReceivable: amount(row.owed_amount_minor) > 0 || undefined,
    owedAmount: row.owed_amount_minor == null ? undefined : amount(row.owed_amount_minor),
    subscriptionId: row.subscription_id ?? undefined,
    savingId: row.saving_id ?? undefined,
    date: row.occurred_at,
  };
}

function mapBudget(row: DbRow): Budget {
  return {
    id: row.id,
    category: row.category_name,
    allocated: amount(row.allocated_minor),
    spent: amount(row.spent_minor),
    periodId: row.period_id,
  };
}

function mapPeriod(row: DbRow): BudgetPeriod {
  return {
    id: row.id,
    alias: row.alias,
    start: new Date(`${row.start_date}T00:00:00`).toISOString(),
    end: new Date(`${row.end_date}T23:59:59`).toISOString(),
    closed: row.status !== 'open',
    status: row.status,
  };
}

function mapSubscription(row: DbRow): Subscription {
  return {
    id: row.id,
    name: row.name,
    amount: amount(row.amount_minor),
    cycle: row.cycle,
    customIntervalDays: row.custom_interval_days ?? undefined,
    startDate: new Date(`${row.start_date}T12:00:00`).toISOString(),
    endDate: row.end_date ? new Date(`${row.end_date}T12:00:00`).toISOString() : null,
    nextBillingDate: new Date(`${row.next_billing_date}T12:00:00`).toISOString(),
    reminderDaysBefore: row.reminder_days_before,
    status: row.status,
  };
}

function mapReceivable(row: DbRow): Receivable {
  return {
    id: row.id,
    person: row.person_snapshot,
    amount: amount(row.original_amount_minor),
    source: row.source_note || row.source_type,
    date: row.created_at,
    settled: row.status === 'settled',
    status: row.status,
    paid: amount(row.paid_minor),
    settledAt: row.settled_at ?? undefined,
    settledByTxId: row.settled_by_tx_id ?? undefined,
    sourceTransactionId: row.source_transaction_id ?? undefined,
    manual: row.source_type === 'manual',
  };
}

function mapPlan(row: DbRow): Plan {
  return {
    id: row.id,
    title: row.title,
    target: amount(row.inputs?.target_minor),
    saved: amount(row.inputs?.saved_minor),
    targetDate: row.target_date ?? undefined,
    status: row.status,
  };
}

function mapSaving(row: DbRow): Saving {
  return {
    id: row.id,
    name: row.name,
    walletId: row.wallet_id,
    balance: amount(row.current_balance_minor),
    target: row.target_minor == null ? undefined : amount(row.target_minor),
    targetDate: row.target_date ?? undefined,
    emoji: row.emoji ?? undefined,
    ownership: row.ownership === 'other' ? 'other' : 'self',
    archived: Boolean(row.archived_at),
  };
}

function mapReminder(row: DbRow): Reminder {
  return {
    id: row.id,
    title: row.title,
    date: row.due_at,
    note: row.note ?? undefined,
    done: row.status === 'done',
    amount: row.amount_minor == null ? undefined : amount(row.amount_minor),
  };
}

export function createSupabaseRepositories(
  supabase: SupabaseClient,
  workspaceId: string,
  userId: string,
): DataRepositories {
  async function activePeriodId() {
    const { data, error } = await supabase
      .from('budget_periods')
      .select('id')
      .eq('workspace_id', workspaceId)
      .eq('status', 'open')
      .single();
    throwIfError(error, 'Periode berjalan gagal dimuat');
    return data!.id as string;
  }

  async function isPeriodOpen(periodId?: string) {
    if (!periodId) return false;
    const { data, error } = await supabase.from('budget_periods').select('status')
      .eq('workspace_id', workspaceId).eq('id', periodId).maybeSingle();
    throwIfError(error, 'Periode transaksi gagal dimuat');
    return data?.status === 'open';
  }

  async function ensureCategory(name: string, flow: 'expense' | 'income') {
    const path = categoryPath(name, flow);
    const labels = path.length > 0 ? path : [name.trim() || 'Lainnya'];
    let parentId: string | null = null;

    for (const [index, label] of labels.entries()) {
      const findNode = async () => {
        let query = supabase
          .from('categories')
          .select('id')
          .eq('flow', flow)
          .eq('normalized_name', label.trim().toLowerCase())
          .is('archived_at', null)
          .or(`workspace_id.is.null,workspace_id.eq.${workspaceId}`)
          .limit(1);
        query = parentId === null ? query.is('parent_id', null) : query.eq('parent_id', parentId);
        return query.maybeSingle();
      };

      const { data: existing, error: findError } = await findNode();
      throwIfError(findError, 'Kategori gagal dimuat');
      if (existing) {
        parentId = existing.id as string;
        continue;
      }

      const { data, error } = await supabase
        .from('categories')
        .insert({
          workspace_id: workspaceId,
          flow,
          parent_id: parentId,
          depth: index + 1,
          name: label,
          is_system: false,
          created_by: userId,
        })
        .select('id')
        .single();
      if (error?.message.toLowerCase().includes('duplicate')) {
        const { data: raced, error: racedError } = await findNode();
        throwIfError(racedError, 'Kategori gagal dimuat');
        if (!raced) throw new Error(describeDbError('Kategori gagal dibuat', error.message));
        parentId = raced.id as string;
      } else {
        throwIfError(error, 'Kategori gagal dibuat');
        parentId = data!.id as string;
      }
    }
    return parentId!;
  }

  async function postPayload(item: Omit<Transaction, 'id'>) {
    let dbType: Transaction['type'] | 'credit_payment' = item.type;
    if (item.type === 'transfer' && item.toWalletId) {
      const { data, error } = await supabase
        .from('wallets')
        .select('wallet_class')
        .eq('workspace_id', workspaceId)
        .eq('id', item.toWalletId)
        .single();
      throwIfError(error, 'Dompet tujuan gagal dimuat');
      if (data?.wallet_class === 'liability') dbType = 'credit_payment';
    }
    return {
      workspace_id: workspaceId,
      idempotency_key: idempotencyKey(),
      type: dbType,
      nature: dbNature(item),
      amount_minor: item.amount,
      occurred_at: item.date,
      source_wallet_id: item.walletId,
      destination_wallet_id: item.toWalletId ?? null,
      // Pembayaran kartu tidak pernah memakai kategori anggaran. Tag ini disimpan
      // sebagai snapshot agar dapat dibaca dan difilter seperti tag transaksi lain.
      category_name: dbType === 'credit_payment' ? CREDIT_CARD_PAYMENT_TAG : item.labels.at(-1) ?? null,
      merchant: item.merchant ?? null,
      budget_id: item.type === 'expense' || dbType === 'transfer'
        ? item.budgetId ?? null
        : null,
      installment_tenor_months: item.type === 'expense'
        ? item.installmentTenorMonths ?? null
        : null,
      installment_paid_months: item.type === 'expense'
        ? item.installmentInitialPaidMonths ?? item.installmentPaidMonths ?? null
        : null,
      installment_item_total_minor: item.type === 'expense'
        ? item.installmentItemTotal ?? null
        : null,
      installment_interest_total_minor: item.type === 'expense'
        ? item.installmentInterestTotal ?? null
        : null,
      installment_pricing_mode: item.type === 'expense'
        ? item.installmentPricingMode ?? null
        : null,
      installment_allocations: dbType === 'credit_payment'
        ? allocationPayload(item)
        : [],
      benefit_scope: item.type === 'expense' ? item.benefitScope ?? null : null,
      recipient: item.recipient ?? null,
      owed_amount_minor: item.owedAmount ?? null,
      settles_receivable_id: item.settlesReceivableId ?? null,
      subscription_id: item.subscriptionId ?? null,
      saving_id: item.savingId ?? null,
      note: item.note ?? null,
    };
  }

  /** `reason` menjadi catatan jurnal penyesuaian saldo bila saldo ikut berubah. */
  async function updateWallet(id: string, patch: Partial<Wallet>, reason?: string): Promise<Wallet> {
    const before = await wallets.get(id);
    if (!before) throw new Error('Dompet ini sudah diarsipkan. Muat ulang halaman.');
    const payload = {
      workspace_id: workspaceId,
      wallet_id: id,
      idempotency_key: idempotencyKey(),
      name: patch.name ?? before.name,
      institution_name: patch.bank ?? before.bank ?? null,
      last4: patch.last4 ?? before.last4 ?? null,
      phone_masked: patch.phone ?? before.phone ?? null,
      card_network: patch.cardNetwork ?? before.cardNetwork ?? null,
      credit_limit_minor: patch.creditLimit ?? before.creditLimit ?? null,
      // Fungsi database menolak field tagihan kartu kredit untuk wallet aset.
      // Jangan sertakan key ini sama sekali saat rekening debit diperbarui.
      ...(before.kind === 'credit' ? {
        previous_period_bill_minor: patch.previousPeriodBill ?? before.previousPeriodBill ?? 0,
      } : {}),
      target_balance_minor: patch.balance ?? before.balance,
      visible_in_feed: false,
      reason: reason ?? `Penyesuaian saldo ${patch.name ?? before.name}`,
    };
    const { error } = await supabase.rpc('update_wallet_with_network', { p_payload: payload });
    throwIfError(error, 'Dompet gagal diubah');
    return (await wallets.get(id))!;
  }

  const wallets: Repository<Wallet> = {
    async list() {
      const { data, error } = await supabase
        .from('wallets').select('*')
        .eq('workspace_id', workspaceId).is('archived_at', null)
        .order('created_at');
      throwIfError(error, 'Dompet gagal dimuat');
      return (data ?? []).map(mapWallet);
    },
    async get(id) {
      const { data, error } = await supabase
        .from('wallets').select('*')
        .eq('workspace_id', workspaceId).eq('id', id).maybeSingle();
      throwIfError(error, 'Dompet gagal dimuat');
      return data ? mapWallet(data) : null;
    },
    async create(item) {
      const payload = {
        workspace_id: workspaceId,
        idempotency_key: idempotencyKey(),
        name: item.name,
        wallet_class: item.kind === 'credit' ? 'liability' : 'asset',
        medium: item.medium ?? (item.kind === 'credit' ? 'credit' : 'bank'),
        institution_name: item.bank ?? null,
        last4: item.last4 ?? null,
        phone_masked: item.phone ?? null,
        credit_limit_minor: item.creditLimit ?? null,
        previous_period_bill_minor: item.previousPeriodBill ?? (item.kind === 'credit' ? item.balance : 0),
        opening_balance_minor: item.balance,
      };
      const { data, error } = await supabase.rpc('create_wallet_with_network', {
        p_payload: {
          ...payload,
          card_network: item.cardNetwork ?? null,
        },
      });
      throwIfError(error, 'Dompet gagal dibuat');
      return (await wallets.get(data as string))!;
    },
    update: (id, patch) => updateWallet(id, patch),
    async remove(id) {
      const { data: candidates, error: candidateError } = await supabase
        .from('wallets').select('id')
        .eq('workspace_id', workspaceId).eq('wallet_class', 'asset')
        .is('archived_at', null).neq('id', id).limit(1);
      throwIfError(candidateError, 'Dompet tujuan gagal dimuat');
      const { error } = await supabase.rpc('archive_wallet', {
        p_payload: {
          workspace_id: workspaceId,
          wallet_id: id,
          destination_wallet_id: candidates?.[0]?.id ?? null,
          idempotency_key: idempotencyKey(),
        },
      });
      throwIfError(error, 'Dompet gagal diarsipkan');
    },
  };

  const transactions: Repository<Transaction> = {
    async list() {
      const pageSize = 500;
      const all: Transaction[] = [];
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase
          .from('v_transactions').select('*')
          .eq('workspace_id', workspaceId)
          // Urutan stabil penting untuk paging dan tanggal transaksi yang dimundurkan.
          .order('occurred_at', { ascending: false })
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(offset, offset + pageSize - 1);
        throwIfError(error, 'Transaksi gagal dimuat');
        all.push(...(data ?? []).map(mapTransaction));
        if ((data ?? []).length < pageSize) break;
      }
      return all;
    },
    async get(id) {
      const { data, error } = await supabase
        .from('v_transactions').select('*')
        .eq('workspace_id', workspaceId).eq('id', id).maybeSingle();
      throwIfError(error, 'Transaksi gagal dimuat');
      if (!data) return null;
      const transaction = mapTransaction(data);
      if (data.type === 'credit_payment') {
        const { data: allocations, error: allocationError } = await supabase
          .from('credit_payment_installment_allocations')
          .select('installment_transaction_id, installments_paid')
          .eq('workspace_id', workspaceId)
          .eq('payment_transaction_id', id);
        throwIfError(allocationError, 'Cicilan gagal dimuat');
        transaction.creditPaymentInstallments = (allocations ?? []).map((allocation) => ({
          installmentTransactionId: allocation.installment_transaction_id,
          installmentsPaid: allocation.installments_paid,
        }));
      }
      return transaction;
    },
    async create(item) {
      const payload = await postPayload(item);
      const { data, error } = payload.type === 'credit_payment'
        ? await supabase.rpc('post_credit_payment_with_installments', { p_payload: payload })
        : await supabase.rpc('post_transaction_with_benefit_scope', { p_payload: payload });
      throwIfError(error, 'Transaksi gagal disimpan');
      return (await transactions.get(data as string))!;
    },
    async update(id, patch) {
      const before = await transactions.get(id);
      if (!before) throw new Error('Transaksi ini sudah dihapus. Muat ulang halaman.');
      const next = { ...before, ...patch };
      // Form mengirim angsuran awal lewat `installmentPaidMonths`; tanpa ini nilai lama yang tersimpan.
      if ('installmentPaidMonths' in patch) next.installmentInitialPaidMonths = patch.installmentPaidMonths;
      const mode = transactionEditMode(before, next, await isPeriodOpen(before.periodId));
      if (mode === 'paid') {
        throw new Error('Cicilan ini sudah pernah dibayar, jadi jenis dan kartunya tidak bisa diubah.');
      }
      if (mode === 'closed') {
        throw new Error('Periodenya sudah ditutup. Nominal, dompet, dan jenisnya tidak bisa diubah.');
      }
      if (mode === 'details' || mode === 'receivable') {
        const command = mode === 'details' ? 'update_transaction_details' : 'convert_expense_to_receivable';
        const { error } = await supabase.rpc(command, {
          p_payload: {
            workspace_id: workspaceId,
            transaction_id: id,
            note: next.note ?? null,
            category_name: next.labels.at(-1) ?? null,
            recipient: next.recipient ?? null,
            benefit_scope: next.benefitScope ?? null,
            occurred_at: next.date,
            ...(before.installmentTenorMonths ? {
              item_total_minor: next.installmentItemTotal ?? null,
              interest_total_minor: next.installmentInterestTotal ?? 0,
              pricing_mode: next.installmentPricingMode ?? 'monthly',
              tenor_months: next.installmentTenorMonths ?? null,
              initial_paid_months: next.installmentInitialPaidMonths ?? 0,
            } : {}),
            // Alokasi hanya ditulis ulang bila berubah, supaya nominal per angsurannya tetap.
            ...(allocationKey(before) === allocationKey(next) ? {} : {
              installment_allocations: allocationPayload(next),
            }),
          },
        });
        throwIfError(error, 'Transaksi gagal diubah');
        return (await transactions.get(id))!;
      }
      const replacement = await postPayload(next);
      const { data, error } = await supabase.rpc('replace_transaction_with_benefit_scope', {
        p_payload: {
          workspace_id: workspaceId,
          transaction_id: id,
          idempotency_key: idempotencyKey(),
          reason: 'Transaksi diedit',
          benefit_scope: next.type === 'expense' ? next.benefitScope ?? null : null,
          replacement,
        },
      });
      throwIfError(error, 'Transaksi gagal diubah');
      return (await transactions.get(data as string))!;
    },
    async remove(id) {
      const { error } = await supabase.rpc('reverse_transaction', {
        p_payload: {
          workspace_id: workspaceId,
          transaction_id: id,
          idempotency_key: idempotencyKey(),
          reason: 'Transaksi dihapus pengguna',
        },
      });
      throwIfError(error, 'Transaksi gagal dihapus');
    },
  };

  async function listInstallments(): Promise<Transaction[]> {
    const pageSize = 500;
    const all: Transaction[] = [];
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await supabase
        .from('v_transactions').select('*')
        .eq('workspace_id', workspaceId)
        .not('installment_tenor_months', 'is', null)
        .order('occurred_at', { ascending: false })
        .range(offset, offset + pageSize - 1);
      throwIfError(error, 'Cicilan gagal dimuat');
      all.push(...(data ?? []).map(mapTransaction));
      if ((data ?? []).length < pageSize) break;
    }
    return all;
  }

  /**
   * Tagihan akhir kartu menjadi tagihan pembuka periode yang baru dibuka:
   * saldo kartu (tagihan lalu − pembayaran + belanja) ditambah angsuran cicilan yang jatuh
   * tempo sejak awal periode yang ditutup sampai sehari sebelum periode baru.
   *
   * Angsuran itu dicatat sebagai penyesuaian saldo kartu dengan catatan tetap. Bila catatan
   * yang sama sudah ada di periode baru, angsurannya tidak ditambahkan lagi, sehingga
   * pemanggilan ulang tetap aman. Pengguna masih dapat mengoreksi baseline lewat Edit Kartu.
   */
  async function carryCreditBillsToOpenedPeriod() {
    const allPeriods = await periods.list();
    const opened = allPeriods.find(period => period.status === 'open');
    if (!opened) return;
    const closed = allPeriods
      .filter(period => period.status === 'closed' && dayKey(period.end) < dayKey(opened.start))
      .sort((a, b) => dayKey(b.end).localeCompare(dayKey(a.end)))[0];
    const [creditWallets, installmentList, carried] = await Promise.all([
      wallets.list().then(list => list.filter(wallet => wallet.kind === 'credit')),
      listInstallments(),
      supabase.from('v_transactions').select('wallet_id, note')
        .eq('workspace_id', workspaceId).eq('period_id', opened.id).eq('type', 'adjustment')
        .then(({ data, error }) => {
          throwIfError(error, 'Tagihan cicilan gagal dimuat');
          return (data ?? []) as Array<{ wallet_id: string; note: string | null }>;
        }),
    ]);
    const note = closed ? installmentCarryNote(closed.alias) : '';
    await Promise.all(creditWallets.map(async (wallet) => {
      const charges = closed
        ? installmentChargesBetween(
          installmentList, wallet.id, dayKey(closed.start), dayKey(addDays(new Date(opened.start), -1)),
        )
        : 0;
      const alreadyCarried = carried.some(row => row.wallet_id === wallet.id && row.note === note);
      const bill = Math.max(0, wallet.balance) + (alreadyCarried ? 0 : charges);
      await updateWallet(wallet.id, { balance: bill, previousPeriodBill: bill }, charges > 0 ? note : undefined);
    }));
  }

  const budgets: Repository<Budget> = {
    async list() {
      const { data, error } = await supabase
        .from('v_budget_progress').select('*')
        .eq('workspace_id', workspaceId).is('archived_at', null);
      throwIfError(error, 'Anggaran gagal dimuat');
      return (data ?? []).map(mapBudget);
    },
    async get(id) {
      const { data, error } = await supabase
        .from('v_budget_progress').select('*')
        .eq('workspace_id', workspaceId).eq('id', id).maybeSingle();
      throwIfError(error, 'Anggaran gagal dimuat');
      return data ? mapBudget(data) : null;
    },
    async create(item) {
      const categoryId = await ensureCategory(item.category, 'expense');
      const periodId = await activePeriodId();
      const { data, error } = await supabase.from('budgets').insert({
        workspace_id: workspaceId,
        period_id: periodId,
        category_id: categoryId,
        name: item.category.trim(),
        allocated_minor: item.allocated,
        created_by: userId,
      }).select('id').single();
      throwIfError(error, 'Anggaran gagal dibuat');
      return (await budgets.get(data!.id))!;
    },
    async update(id, patch) {
      const current = await budgets.get(id);
      if (!current) throw new Error('Anggaran ini sudah dihapus. Muat ulang halaman.');
      // PostgREST tidak menganggap pembaruan dengan nol baris (mis. akses hanya-baca
      // atau periode sudah ditutup) sebagai error. Minta kembali barisnya agar UI
      // tidak pernah menampilkan notifikasi sukses palsu.
      const { data, error } = await supabase.from('budgets').update({
        // Nama anggaran independen dari kategori internal. Mengubah "Offering"
        // menjadi "Persembahan" tidak boleh dipetakan balik ke kategori sistem.
        name: patch.category?.trim() || current.category,
        allocated_minor: patch.allocated ?? current.allocated,
      }).eq('workspace_id', workspaceId).eq('id', id).select('id').maybeSingle();
      throwIfError(error, 'Anggaran gagal diubah');
      if (!data) {
        throw new Error('Anggaran gagal diubah. Periodenya mungkin sudah ditutup.');
      }
      return (await budgets.get(id))!;
    },
    async remove(id) {
      const { error } = await supabase.from('budgets')
        .delete().eq('workspace_id', workspaceId).eq('id', id);
      throwIfError(error, 'Anggaran gagal dihapus');
    },
  };

  const periods: Repository<BudgetPeriod> = {
    async list() {
      const { data, error } = await supabase.from('budget_periods').select('*')
        .eq('workspace_id', workspaceId).order('start_date', { ascending: false });
      throwIfError(error, 'Periode gagal dimuat');
      return (data ?? []).map(mapPeriod);
    },
    async get(id) {
      const { data, error } = await supabase.from('budget_periods').select('*')
        .eq('workspace_id', workspaceId).eq('id', id).maybeSingle();
      throwIfError(error, 'Periode gagal dimuat');
      return data ? mapPeriod(data) : null;
    },
    async create(item) {
      const { data: openPeriod, error: openPeriodError } = await supabase
        .from('budget_periods')
        .select('id')
        .eq('workspace_id', workspaceId)
        .eq('status', 'open')
        .limit(1)
        .maybeSingle();
      throwIfError(openPeriodError, 'Periode berjalan gagal dimuat');
      const { data, error } = await supabase.from('budget_periods').insert({
        workspace_id: workspaceId,
        alias: item.alias,
        start_date: item.start.slice(0, 10),
        end_date: item.end.slice(0, 10),
        status: openPeriod ? 'draft' : 'open',
        created_by: userId,
      }).select('*').single();
      throwIfError(error, 'Periode gagal dibuat');
      return mapPeriod(data!);
    },
    async update(id, patch) {
      const changes: DbRow = {};
      if (patch.alias !== undefined) changes.alias = patch.alias;
      if (patch.start !== undefined) changes.start_date = patch.start.slice(0, 10);
      if (patch.end !== undefined) changes.end_date = patch.end.slice(0, 10);
      const { data, error } = await supabase.from('budget_periods').update(changes)
        .eq('workspace_id', workspaceId).eq('id', id).select('*').single();
      throwIfError(error, 'Periode gagal diubah');
      return mapPeriod(data!);
    },
    async remove(id) {
      const { error } = await supabase.rpc('delete_draft_budget_period', {
        p_payload: {
          workspace_id: workspaceId,
          period_id: id,
          idempotency_key: idempotencyKey(),
        },
      });
      throwIfError(error, 'Draf gagal dihapus');
    },
  };

  const subscriptions: Repository<Subscription> = {
    async list() {
      const { data, error } = await supabase.from('subscriptions')
        .select('*')
        .eq('workspace_id', workspaceId).order('next_billing_date');
      throwIfError(error, 'Langganan gagal dimuat');
      return (data ?? []).map(mapSubscription);
    },
    async get(id) {
      const { data, error } = await supabase.from('subscriptions')
        .select('*')
        .eq('workspace_id', workspaceId).eq('id', id).maybeSingle();
      throwIfError(error, 'Langganan gagal dimuat');
      return data ? mapSubscription(data) : null;
    },
    async create(item) {
      const { data, error } = await supabase.from('subscriptions').insert({
        workspace_id: workspaceId,
        name: item.name,
        amount_minor: item.amount,
        cycle: item.cycle,
        custom_interval_days: item.customIntervalDays ?? null,
        start_date: item.startDate.slice(0, 10),
        end_date: item.endDate?.slice(0, 10) ?? null,
        next_billing_date: item.nextBillingDate.slice(0, 10),
        reminder_days_before: item.reminderDaysBefore,
        status: item.status,
        created_by: userId,
      }).select('id').single();
      throwIfError(error, 'Langganan gagal dibuat');
      return (await subscriptions.get(data!.id))!;
    },
    async update(id, patch) {
      const current = await subscriptions.get(id);
      if (!current) throw new Error('Langganan ini sudah dihapus. Muat ulang halaman.');
      const next = { ...current, ...patch };
      const { error } = await supabase.from('subscriptions').update({
        name: next.name,
        amount_minor: next.amount,
        cycle: next.cycle,
        custom_interval_days: next.customIntervalDays ?? null,
        end_date: next.endDate?.slice(0, 10) ?? null,
        next_billing_date: next.nextBillingDate.slice(0, 10),
        reminder_days_before: next.reminderDaysBefore,
        status: next.status,
      }).eq('workspace_id', workspaceId).eq('id', id);
      throwIfError(error, 'Langganan gagal diubah');
      return (await subscriptions.get(id))!;
    },
    async remove(id) {
      const { error } = await supabase.from('subscriptions').update({ status: 'cancelled' })
        .eq('workspace_id', workspaceId).eq('id', id);
      throwIfError(error, 'Langganan gagal dibatalkan');
    },
  };

  const receivables: Repository<Receivable> = {
    async list() {
      const { data, error } = await supabase.from('v_receivable_balances').select('*')
        .eq('workspace_id', workspaceId).order('created_at', { ascending: false });
      throwIfError(error, 'Piutang gagal dimuat');
      return (data ?? []).map(mapReceivable);
    },
    async get(id) {
      const { data, error } = await supabase.from('v_receivable_balances').select('*')
        .eq('workspace_id', workspaceId).eq('id', id).maybeSingle();
      throwIfError(error, 'Piutang gagal dimuat');
      return data ? mapReceivable(data) : null;
    },
    async create(item) {
      const { data, error } = await supabase.rpc('create_manual_receivable', {
        p_payload: {
          workspace_id: workspaceId,
          idempotency_key: idempotencyKey(),
          person: item.person,
          amount_minor: item.amount,
          occurred_at: item.date,
          source_note: item.source,
        },
      });
      throwIfError(error, 'Piutang gagal dibuat');
      return (await receivables.get(data as string))!;
    },
    async update(id, patch) {
      if (patch.settled) {
        await settleReceivable(id);
        return (await receivables.get(id))!;
      }
      const { error } = await supabase.rpc('update_receivable', {
        p_payload: {
          workspace_id: workspaceId,
          receivable_id: id,
          idempotency_key: idempotencyKey(),
          person: patch.person ?? null,
          source_note: patch.source ?? null,
          amount_minor: patch.amount ?? null,
        },
      });
      throwIfError(error, 'Piutang gagal diubah');
      return (await receivables.get(id))!;
    },
    async remove(id) {
      // Transaksi asalnya tetap ada dan berubah jadi pengeluaran Giving › Social.
      const { error } = await supabase.rpc('delete_receivable', {
        p_payload: {
          workspace_id: workspaceId,
          receivable_id: id,
          idempotency_key: idempotencyKey(),
          reason: 'Piutang dihapus pengguna',
          category_name: 'Social',
          benefit_scope: 'other',
        },
      });
      throwIfError(error, 'Piutang gagal dihapus');
    },
  };

  const plans: Repository<Plan> = {
    async list() {
      const { data, error } = await supabase.from('financial_plans').select('*')
        .eq('workspace_id', workspaceId).order('created_at', { ascending: false });
      throwIfError(error, 'Rencana gagal dimuat');
      return (data ?? []).map(mapPlan);
    },
    async get(id) {
      const { data, error } = await supabase.from('financial_plans').select('*')
        .eq('workspace_id', workspaceId).eq('id', id).maybeSingle();
      throwIfError(error, 'Rencana gagal dimuat');
      return data ? mapPlan(data) : null;
    },
    async create(item) {
      const { data, error } = await supabase.from('financial_plans').insert({
        workspace_id: workspaceId,
        type: 'target_fund',
        title: item.title,
        status: item.status,
        inputs: { target_minor: item.target, saved_minor: item.saved },
        target_date: item.targetDate ?? null,
        created_by: userId,
      }).select('*').single();
      throwIfError(error, 'Rencana gagal dibuat');
      return mapPlan(data!);
    },
    async update(id, patch) {
      const current = await plans.get(id);
      if (!current) throw new Error('Rencana ini sudah dihapus. Muat ulang halaman.');
      const next = { ...current, ...patch };
      const { data, error } = await supabase.from('financial_plans').update({
        title: next.title,
        status: next.status,
        inputs: { target_minor: next.target, saved_minor: next.saved },
        target_date: next.targetDate ?? null,
      }).eq('workspace_id', workspaceId).eq('id', id).select('*').single();
      throwIfError(error, 'Rencana gagal diubah');
      return mapPlan(data!);
    },
    async remove(id) {
      const { error } = await supabase.from('financial_plans').delete()
        .eq('workspace_id', workspaceId).eq('id', id);
      throwIfError(error, 'Rencana gagal dihapus');
    },
  };

  const savings: Repository<Saving> = {
    async list() {
      const { data, error } = await supabase.from('savings_goals').select('*')
        .eq('workspace_id', workspaceId).order('created_at');
      throwIfError(error, 'Tabungan gagal dimuat');
      return (data ?? []).map(mapSaving);
    },
    async get(id) {
      const { data, error } = await supabase.from('savings_goals').select('*')
        .eq('workspace_id', workspaceId).eq('id', id).maybeSingle();
      throwIfError(error, 'Tabungan gagal dimuat');
      return data ? mapSaving(data) : null;
    },
    async create(item) {
      const { data, error } = await supabase.rpc('create_saving_goal', {
        p_payload: {
          workspace_id: workspaceId,
          idempotency_key: idempotencyKey(),
          wallet_id: item.walletId,
          name: item.name,
          balance_minor: 0,
          target_minor: item.target ?? null,
          target_date: item.targetDate ?? null,
          emoji: item.emoji ?? null,
          ownership: item.ownership,
        },
      });
      throwIfError(error, 'Tabungan gagal dibuat');
      return (await savings.get(data as string))!;
    },
    async update(id, patch) {
      const current = await savings.get(id);
      if (!current) throw new Error('Tabungan ini sudah dihapus. Muat ulang halaman.');
      const next = { ...current, ...patch };
      const { error } = await supabase.rpc('update_saving_goal', {
        p_payload: {
          workspace_id: workspaceId,
          saving_id: id,
          idempotency_key: idempotencyKey(),
          wallet_id: next.walletId,
          name: next.name,
          target_minor: next.target ?? null,
          target_date: next.targetDate ?? null,
          emoji: next.emoji ?? null,
          ownership: next.ownership,
        },
      });
      throwIfError(error, 'Tabungan gagal diubah');
      return (await savings.get(id))!;
    },
    async remove(id) {
      const { error } = await supabase.rpc('archive_saving_goal', {
        p_payload: {
          workspace_id: workspaceId,
          saving_id: id,
          idempotency_key: idempotencyKey(),
        },
      });
      throwIfError(error, 'Tabungan gagal dihapus');
    },
  };

  const reminders: Repository<Reminder> = {
    async list() {
      const { data, error } = await supabase.from('reminders').select('*')
        .eq('workspace_id', workspaceId).order('due_at');
      throwIfError(error, 'Pengingat gagal dimuat');
      return (data ?? []).map(mapReminder);
    },
    async get(id) {
      const { data, error } = await supabase.from('reminders').select('*')
        .eq('workspace_id', workspaceId).eq('id', id).maybeSingle();
      throwIfError(error, 'Pengingat gagal dimuat');
      return data ? mapReminder(data) : null;
    },
    async create(item) {
      const { data, error } = await supabase.from('reminders').insert({
        workspace_id: workspaceId,
        title: item.title,
        due_at: item.date,
        amount_minor: item.amount ?? null,
        note: item.note ?? null,
        status: item.done ? 'done' : 'open',
        completed_at: item.done ? new Date().toISOString() : null,
        completed_by: item.done ? userId : null,
        created_by: userId,
      }).select('*').single();
      throwIfError(error, 'Pengingat gagal dibuat');
      return mapReminder(data!);
    },
    async update(id, patch) {
      const current = await reminders.get(id);
      if (!current) throw new Error('Pengingat ini sudah dihapus. Muat ulang halaman.');
      const next = { ...current, ...patch };
      if (patch.done !== undefined) {
        const { error } = await supabase.rpc('mark_reminder_done', {
          p_reminder_id: id,
          p_done: patch.done,
        });
        throwIfError(error, 'Pengingat gagal diubah');
      }
      const changes: DbRow = {};
      if (patch.title !== undefined) changes.title = next.title;
      if (patch.date !== undefined) changes.due_at = next.date;
      if (patch.amount !== undefined) changes.amount_minor = next.amount ?? null;
      if (patch.note !== undefined) changes.note = next.note ?? null;
      if (Object.keys(changes).length) {
        const { error } = await supabase.from('reminders').update(changes)
          .eq('workspace_id', workspaceId).eq('id', id);
        throwIfError(error, 'Pengingat gagal diubah');
      }
      return (await reminders.get(id))!;
    },
    async remove(id) {
      const { error } = await supabase.from('reminders').delete()
        .eq('workspace_id', workspaceId).eq('id', id);
      throwIfError(error, 'Pengingat gagal dihapus');
    },
  };

  async function defaultAssetWalletId(explicit?: string) {
    if (explicit) return explicit;
    const { data: preference } = await supabase.from('user_workspace_preferences')
      .select('default_wallet_id').eq('user_id', userId).eq('workspace_id', workspaceId).maybeSingle();
    if (preference?.default_wallet_id) return preference.default_wallet_id as string;
    const { data, error } = await supabase.from('wallets').select('id')
      .eq('workspace_id', workspaceId).eq('wallet_class', 'asset').is('archived_at', null).limit(1);
    throwIfError(error, 'Dompet penerima gagal dimuat');
    if (!data?.[0]) throw new Error('Buat rekening, e-wallet, atau tunai dulu untuk menerima pelunasan.');
    return data[0].id as string;
  }

  async function settleReceivable(receivableId: string, options: {
    walletId?: string;
    occurredAt?: string;
    note?: string;
  } = {}) {
    const target = await receivables.get(receivableId);
    if (!target) throw new Error('Piutang ini sudah dihapus. Muat ulang halaman.');
    const remaining = target.amount - (target.paid ?? 0);
    if (remaining <= 0) return;
    const destination = await defaultAssetWalletId(options.walletId);
    const { error } = await supabase.rpc('post_transaction', {
      p_payload: {
        workspace_id: workspaceId,
        idempotency_key: idempotencyKey(),
        type: 'income',
        nature: 'non_recurring',
        amount_minor: remaining,
        occurred_at: options.occurredAt ?? new Date().toISOString(),
        source_wallet_id: destination,
        category_name: RECEIVABLE_SETTLEMENT_CATEGORY,
        recipient: target.person,
        settles_receivable_id: receivableId,
        note: options.note?.trim() || `Pelunasan piutang ${target.person}`,
      },
    });
    throwIfError(error, 'Pelunasan gagal dicatat');
  }

  return {
    wallets,
    transactions,
    installments: { list: listInstallments },
    budgets,
    periods,
    subscriptions,
    receivables,
    plans,
    savings,
    reminders,
    commands: {
      async createPeriod(options) {
        const { data, error } = await supabase.rpc('create_budget_period_with_budgets', {
          p_payload: {
            workspace_id: workspaceId,
            idempotency_key: idempotencyKey(),
            alias: options.alias,
            start_date: options.start.slice(0, 10),
            end_date: options.end.slice(0, 10),
            copy_budget_ids: options.budgetIds ?? [],
            close_current: options.closeCurrent ?? false,
          },
        });
        throwIfError(error, 'Periode gagal dibuat');
        const createdPeriod = await periods.get(data as string);
        if (createdPeriod?.status === 'open') await carryCreditBillsToOpenedPeriod();
        return data as string;
      },
      async openPeriod(periodId) {
        const { error } = await supabase.rpc('open_budget_period', {
          p_payload: {
            workspace_id: workspaceId,
            period_id: periodId,
            idempotency_key: idempotencyKey(),
          },
        });
        throwIfError(error, 'Periode gagal dibuka');
        await carryCreditBillsToOpenedPeriod();
      },
      async closePeriod(periodId, options) {
        const command = options.targetDraftId ? 'close_budget_period_to_draft' : 'close_budget_period';
        const { data, error } = await supabase.rpc(command, {
          p_payload: {
            workspace_id: workspaceId,
            period_id: periodId,
            ...(options.targetDraftId ? { target_draft_id: options.targetDraftId } : {}),
            create_next: options.createNext,
            next_alias: options.createNext ? options.nextAlias ?? '' : '',
            copy_budgets: options.createNext || Boolean(options.targetDraftId),
            ...((options.createNext || options.targetDraftId) && options.budgetIds
              ? { copy_budget_ids: options.budgetIds }
              : {}),
            idempotency_key: idempotencyKey(),
          },
        });
        throwIfError(error, 'Periode gagal ditutup');
        const openedPeriod = (await periods.list()).find(period => period.status === 'open');
        if (openedPeriod) await carryCreditBillsToOpenedPeriod();
        // Melanjutkan ke draft juga menghasilkan id periode yang kini dibuka.
        return options.createNext || options.targetDraftId ? (data as string) : null;
      },
      async adjustSaving(savingId, value, action) {
        const { error } = await supabase.rpc('adjust_saving', {
          p_payload: {
            workspace_id: workspaceId,
            saving_id: savingId,
            amount_minor: value,
            action,
            idempotency_key: idempotencyKey(),
          },
        });
        throwIfError(error, 'Tabungan gagal diubah');
      },
      settleReceivable,
      async markReminderDone(reminderId, done) {
        const { error } = await supabase.rpc('mark_reminder_done', {
          p_reminder_id: reminderId,
          p_done: done,
        });
        throwIfError(error, 'Pengingat gagal diubah');
      },
      async billInstallmentCharges(walletId, charges) {
        // Berurutan: tiap penyesuaian membaca saldo kartu hasil penyesuaian sebelumnya.
        for (const charge of charges) {
          const wallet = await wallets.get(walletId);
          if (!wallet || wallet.kind !== 'credit') throw new Error('Kartu ini sudah diarsipkan. Muat ulang halaman.');
          await updateWallet(walletId, {
            balance: Math.max(0, wallet.balance) + charge.amount,
            previousPeriodBill: (wallet.previousPeriodBill ?? Math.max(0, wallet.balance)) + charge.amount,
          }, installmentCarryNote(charge.periodAlias));
        }
      },
      async archiveWallet(walletId, destinationWalletId) {
        const { error } = await supabase.rpc('archive_wallet', {
          p_payload: {
            workspace_id: workspaceId,
            wallet_id: walletId,
            destination_wallet_id: destinationWalletId ?? null,
            idempotency_key: idempotencyKey(),
          },
        });
        throwIfError(error, 'Dompet gagal diarsipkan');
      },
      async finalizeSplitBill(title, participants, receipts) {
        const { data, error } = await supabase.rpc('finalize_split_bill', {
          p_payload: {
            workspace_id: workspaceId,
            idempotency_key: idempotencyKey(),
            title,
            participants: participants.map((participant) => ({
              client_id: participant.id,
              name: participant.name,
              is_current_user: participant.id === 'me',
              color: participant.color,
            })),
            receipts: receipts.map((receipt) => ({
              client_id: receipt.id,
              name: receipt.name,
              payer_id: receipt.payerId,
              tax_percent: receipt.taxPercent,
              items: receipt.items.map((item) => ({
                client_id: item.id,
                name: item.name,
                price_minor: item.price,
                shared_by: item.sharedBy,
              })),
            })),
          },
        });
        throwIfError(error, 'Split bill gagal disimpan');
        return data as string;
      },
    },
  };
}
