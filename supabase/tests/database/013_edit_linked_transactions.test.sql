begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(56);

insert into auth.users (id, email, raw_user_meta_data, created_at, updated_at)
values (
  '13131313-1313-4131-8131-131313131313',
  'edit-linked-owner@example.test',
  '{"display_name":"Edit Linked Owner"}'::jsonb,
  now(), now()
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '13131313-1313-4131-8131-131313131313', true);
select set_config('request.jwt.claims',
  '{"sub":"13131313-1313-4131-8131-131313131313","role":"authenticated"}', true);

-- Fungsi bantu sementara; ikut hilang saat rollback.
create function pg_temp.ws() returns uuid language sql stable as $$
  select workspace_id from public.workspace_members
  where user_id = '13131313-1313-4131-8131-131313131313'
$$;
create function pg_temp.wallet(p_name text) returns uuid language sql stable as $$
  select id from public.wallets where name = p_name and workspace_id = pg_temp.ws()
$$;
create function pg_temp.balance(p_name text) returns bigint language sql stable as $$
  select current_balance_minor from public.wallets where id = pg_temp.wallet(p_name)
$$;
create function pg_temp.tx(p_note text) returns uuid language sql stable as $$
  select id from public.v_transactions where note = p_note and workspace_id = pg_temp.ws()
$$;
create function pg_temp.post(p_payload jsonb) returns uuid language sql as $$
  select public.post_transaction_with_benefit_scope(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'idempotency_key', gen_random_uuid(),
    'nature', 'planned', 'occurred_at', now()
  ) || p_payload)
$$;
create function pg_temp.edit(p_id uuid, p_payload jsonb) returns uuid language sql as $$
  select public.replace_transaction_with_benefit_scope(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'transaction_id', p_id, 'idempotency_key', gen_random_uuid(),
    'replacement', jsonb_build_object('nature', 'planned', 'occurred_at', now()) || p_payload
  ))
$$;

insert into public.budget_periods (workspace_id, alias, start_date, end_date, status, created_by)
select pg_temp.ws(), 'Periode Edit', current_date - 1, current_date + 30, 'open',
  '13131313-1313-4131-8131-131313131313';

select public.create_wallet_with_network(jsonb_build_object(
  'workspace_id', pg_temp.ws(), 'idempotency_key', gen_random_uuid(),
  'name', name, 'wallet_class', class, 'medium', medium,
  'opening_balance_minor', opening
) || extra)
from (values
  ('Rekening Edit', 'asset', 'bank', 1000000, '{}'::jsonb),
  ('Dompet Kecil', 'asset', 'ewallet', 0, '{}'::jsonb),
  ('Kartu Edit', 'liability', 'credit', 600000,
   '{"previous_period_bill_minor": 600000, "credit_limit_minor": 5000000}'::jsonb)
) as w(name, class, medium, opening, extra);

-- 1. Pengeluaran yang menjadi piutang, lalu dilunasi.
select pg_temp.post(jsonb_build_object(
  'type', 'expense', 'amount_minor', 100000, 'source_wallet_id', pg_temp.wallet('Rekening Edit'),
  'category_name', 'Receivables', 'recipient', 'Budi', 'owed_amount_minor', 100000, 'note', 'Talangan'
));
create temporary table piutang as
  select id from public.receivables where person_snapshot = 'Budi';
select pg_temp.post(jsonb_build_object(
  'type', 'income', 'amount_minor', 100000, 'source_wallet_id', pg_temp.wallet('Rekening Edit'),
  'category_name', 'Reimbursement / Pelunasan Piutang', 'recipient', 'Budi',
  'settles_receivable_id', (select id from piutang), 'note', 'Pelunasan'
));

select lives_ok($command$
  select pg_temp.edit(pg_temp.tx('Pelunasan'), jsonb_build_object(
    'type', 'income', 'amount_minor', 100000, 'source_wallet_id', pg_temp.wallet('Rekening Edit'),
    'category_name', 'Reimbursement / Pelunasan Piutang', 'recipient', 'Budi',
    'settles_receivable_id', (select id from piutang), 'note', 'Pelunasan diubah'
  ))
$command$, 'a full settlement can be edited');
select is((select status::text from public.receivables where id = (select id from piutang)),
  'settled', 'the receivable stays settled after its settlement is edited');
select is((select settles_receivable_id from public.v_transactions where note = 'Pelunasan diubah'),
  (select id from piutang), 'the edited settlement keeps its receivable link');

select lives_ok($command$
  select pg_temp.edit(pg_temp.tx('Pelunasan diubah'), jsonb_build_object(
    'type', 'income', 'amount_minor', 60000, 'source_wallet_id', pg_temp.wallet('Rekening Edit'),
    'category_name', 'Reimbursement / Pelunasan Piutang', 'recipient', 'Budi',
    'settles_receivable_id', (select id from piutang), 'note', 'Pelunasan sebagian'
  ))
$command$, 'a settlement amount can be lowered');
select is((select status::text from public.receivables where id = (select id from piutang)),
  'partial', 'lowering the settlement reopens the remainder');
select is(pg_temp.balance('Rekening Edit'), 960000::bigint, 'the wallet reflects the edited settlement');

-- 2. Transaksi asal piutang yang sudah ada pembayarannya.
select lives_ok($command$
  select pg_temp.edit(pg_temp.tx('Talangan'), jsonb_build_object(
    'type', 'expense', 'amount_minor', 120000, 'source_wallet_id', pg_temp.wallet('Rekening Edit'),
    'category_name', 'Receivables', 'recipient', 'Budi Santoso', 'owed_amount_minor', 120000,
    'note', 'Talangan diubah'
  ))
$command$, 'a receivable expense with payments can be edited');
select is((select count(*) from public.receivables where workspace_id = pg_temp.ws()),
  1::bigint, 'editing does not create a second receivable');
select results_eq(
  $q$ select person_snapshot, original_amount_minor, paid_minor, status::text, source_transaction_id
      from public.v_receivable_balances where id = (select id from piutang) $q$,
  $q$ select 'Budi Santoso'::text, 120000::bigint, 60000::bigint, 'partial'::text, pg_temp.tx('Talangan diubah') $q$,
  'the same receivable keeps its payment and takes the new details');
select throws_ok($command$
  select pg_temp.edit(pg_temp.tx('Talangan diubah'), jsonb_build_object(
    'type', 'expense', 'amount_minor', 50000, 'source_wallet_id', pg_temp.wallet('Rekening Edit'),
    'category_name', 'Receivables', 'recipient', 'Budi', 'owed_amount_minor', 50000
  ))
$command$, 'P0001', 'Nominal piutang tidak boleh lebih kecil dari yang sudah dibayar',
  'the receivable cannot drop below what was paid');
select throws_ok($command$
  select pg_temp.edit(pg_temp.tx('Talangan diubah'), jsonb_build_object(
    'type', 'expense', 'amount_minor', 120000, 'source_wallet_id', pg_temp.wallet('Rekening Edit'),
    'category_name', 'Food'
  ))
$command$, 'P0001',
  'Piutang ini sudah ada pembayarannya, jadi transaksinya harus tetap berkategori Receivables',
  'a paid receivable cannot silently become ordinary spending');

-- 3. Dana yang masuk sudah terpakai sebelum transaksinya diedit.
select pg_temp.post(jsonb_build_object(
  'type', 'transfer', 'amount_minor', 200000, 'source_wallet_id', pg_temp.wallet('Rekening Edit'),
  'destination_wallet_id', pg_temp.wallet('Dompet Kecil'), 'note', 'Isi saldo'
));
select pg_temp.post(jsonb_build_object(
  'type', 'expense', 'amount_minor', 150000, 'source_wallet_id', pg_temp.wallet('Dompet Kecil'),
  'category_name', 'Food', 'note', 'Makan'
));
select lives_ok($command$
  select pg_temp.edit(pg_temp.tx('Isi saldo'), jsonb_build_object(
    'type', 'transfer', 'amount_minor', 180000, 'source_wallet_id', pg_temp.wallet('Rekening Edit'),
    'destination_wallet_id', pg_temp.wallet('Dompet Kecil'), 'note', 'Isi saldo diubah'
  ))
$command$, 'a transfer whose money was already spent can be edited');
select is(pg_temp.balance('Dompet Kecil'), 30000::bigint, 'the destination balance is exact after the edit');
select throws_ok($command$
  select pg_temp.edit(pg_temp.tx('Isi saldo diubah'), jsonb_build_object(
    'type', 'transfer', 'amount_minor', 100000, 'source_wallet_id', pg_temp.wallet('Rekening Edit'),
    'destination_wallet_id', pg_temp.wallet('Dompet Kecil')
  ))
$command$, 'P0001', 'Saldo wallet tidak mencukupi', 'an edit still cannot leave a wallet negative');

-- 4. Transfer ke tabungan yang dananya sudah diambil sebagian.
select public.create_saving_goal(jsonb_build_object(
  'workspace_id', pg_temp.ws(), 'idempotency_key', gen_random_uuid(),
  'wallet_id', pg_temp.wallet('Rekening Edit'), 'name', 'Dana Edit', 'balance_minor', 0, 'ownership', 'self'
));
create function pg_temp.goal() returns uuid language sql stable as $$
  select id from public.savings_goals where name = 'Dana Edit' and workspace_id = pg_temp.ws()
$$;
select pg_temp.post(jsonb_build_object(
  'type', 'transfer', 'amount_minor', 100000, 'source_wallet_id', pg_temp.wallet('Rekening Edit'),
  'destination_wallet_id', pg_temp.wallet('Rekening Edit'), 'saving_id', pg_temp.goal(), 'note', 'Nabung'
));
select public.adjust_saving(jsonb_build_object(
  'workspace_id', pg_temp.ws(), 'saving_id', pg_temp.goal(), 'amount_minor', 40000,
  'action', 'release', 'idempotency_key', gen_random_uuid()
));
select lives_ok($command$
  select pg_temp.edit(pg_temp.tx('Nabung'), jsonb_build_object(
    'type', 'transfer', 'amount_minor', 90000, 'source_wallet_id', pg_temp.wallet('Rekening Edit'),
    'destination_wallet_id', pg_temp.wallet('Rekening Edit'), 'saving_id', pg_temp.goal(), 'note', 'Nabung diubah'
  ))
$command$, 'a savings transfer can be edited after part of it was taken out');
select is((select current_balance_minor from public.savings_goals where id = pg_temp.goal()),
  50000::bigint, 'the savings balance is exact after the edit');

-- 5. Cicilan yang sudah punya pembayaran.
select pg_temp.post(jsonb_build_object(
  'type', 'expense', 'amount_minor', 100000, 'source_wallet_id', pg_temp.wallet('Kartu Edit'),
  'category_name', 'Shopping', 'note', 'Laptop', 'benefit_scope', 'self',
  'installment_tenor_months', 3, 'installment_paid_months', 0,
  'installment_item_total_minor', 300000, 'installment_interest_total_minor', 0,
  'installment_pricing_mode', 'monthly'
));
create temporary table cicilan as select pg_temp.tx('Laptop') as id;
select public.post_credit_payment_with_installments(jsonb_build_object(
  'workspace_id', pg_temp.ws(), 'idempotency_key', gen_random_uuid(),
  'type', 'credit_payment', 'nature', 'planned', 'amount_minor', 100000, 'occurred_at', now(),
  'source_wallet_id', pg_temp.wallet('Rekening Edit'), 'destination_wallet_id', pg_temp.wallet('Kartu Edit'),
  'installment_allocations', jsonb_build_array(jsonb_build_object(
    'installment_transaction_id', (select id from cicilan), 'installments_paid', 1))
));
select lives_ok($command$
  select public.update_transaction_details(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'transaction_id', (select id from cicilan),
    'note', 'Laptop kerja', 'category_name', 'Lifestyle', 'benefit_scope', 'shared',
    'occurred_at', now() + interval '2 days',
    'item_total_minor', 270000, 'interest_total_minor', 30000, 'pricing_mode', 'monthly'
  ))
$command$, 'a paid installment can change its note, category, date, and price split');
select results_eq(
  $q$ select note, category_name, benefit_scope, installment_paid_months, installment_interest_total_minor, amount_minor
      from public.v_transactions where id = (select id from cicilan) $q$,
  $q$ select 'Laptop kerja'::text, 'Lifestyle'::text, 'shared'::text, 1::smallint, 30000::bigint, 100000::bigint $q$,
  'details change while progress and the posted amount stay');
select is((select (occurred_at at time zone 'UTC')::date from public.transactions where id = (select id from cicilan)),
  ((now() + interval '2 days') at time zone 'UTC')::date, 'the installment date moved');
select throws_ok($command$
  select pg_temp.edit((select id from cicilan), jsonb_build_object(
    'type', 'expense', 'amount_minor', 150000, 'source_wallet_id', pg_temp.wallet('Kartu Edit'),
    'category_name', 'Shopping', 'installment_tenor_months', 6
  ))
$command$, 'P0001',
  'Pembayaran kartu untuk cicilan ini lebih kecil dari angsuran barunya. Ubah dulu nominal pembayarannya',
  'a paid installment cannot cost more than its payment covered');
select lives_ok($command$
  select pg_temp.edit((select id from cicilan), jsonb_build_object(
    'type', 'expense', 'amount_minor', 50000, 'source_wallet_id', pg_temp.wallet('Kartu Edit'),
    'category_name', 'Lifestyle', 'note', 'Laptop kerja', 'benefit_scope', 'shared',
    'installment_tenor_months', 6, 'installment_paid_months', 0,
    'installment_item_total_minor', 300000, 'installment_interest_total_minor', 0,
    'installment_pricing_mode', 'monthly'
  ))
$command$, 'the amount and tenor of a paid installment can change');
update cicilan set id = pg_temp.tx('Laptop kerja');
select results_eq(
  $q$ select t.installment_tenor_months, t.installment_paid_months, a.amount_minor
      from public.v_transactions t
      join public.credit_payment_installment_allocations a on a.installment_transaction_id = t.id
      where t.id = (select id from cicilan) $q$,
  $q$ select 6::smallint, 1::smallint, 50000::bigint $q$,
  'its card payment follows the new installment');
select throws_ok($command$
  select pg_temp.edit((select id from cicilan), jsonb_build_object(
    'type', 'expense', 'amount_minor', 50000, 'source_wallet_id', pg_temp.wallet('Kartu Edit'),
    'category_name', 'Shopping'
  ))
$command$, 'P0001', 'Cicilan ini sudah punya pembayaran, jadi harus tetap cicilan di kartu yang sama',
  'a paid installment cannot become an ordinary purchase');
select lives_ok($command$
  select public.update_transaction_details(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'transaction_id', (select id from cicilan),
    'note', 'Laptop kerja', 'category_name', 'Lifestyle', 'tenor_months', 8, 'initial_paid_months', 1,
    'item_total_minor', 400000, 'interest_total_minor', 0, 'pricing_mode', 'monthly'
  ))
$command$, 'the tenor can change in place while the monthly amount stays');
select throws_ok($command$
  select public.update_transaction_details(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'transaction_id', (select id from cicilan),
    'category_name', 'Lifestyle', 'tenor_months', 10, 'initial_paid_months', 1,
    'item_total_minor', 400000, 'interest_total_minor', 0, 'pricing_mode', 'item_total'
  ))
$command$, 'P0001', 'Harga, bunga, dan tenornya tidak cocok dengan cicilan per bulan yang sudah tercatat',
  'an in-place change cannot contradict the posted monthly amount');

-- Pembayaran kartu kredit: nominal dan alokasinya ikut diganti.
create temporary table bayar as
  select id from public.v_transactions where type = 'credit_payment' and workspace_id = pg_temp.ws();
select lives_ok($command$
  select pg_temp.edit((select id from bayar), jsonb_build_object(
    'type', 'credit_payment', 'amount_minor', 150000, 'note', 'Bayar kartu',
    'source_wallet_id', pg_temp.wallet('Rekening Edit'), 'destination_wallet_id', pg_temp.wallet('Kartu Edit'),
    'installment_allocations', jsonb_build_array(jsonb_build_object(
      'installment_transaction_id', (select id from cicilan), 'installments_paid', 2))
  ))
$command$, 'a card payment can change its amount and allocations');
select is((select installment_paid_months from public.v_transactions where id = (select id from cicilan)),
  3::smallint, 'installment progress follows the edited payment');
select throws_ok($command$
  select pg_temp.edit(pg_temp.tx('Bayar kartu'), jsonb_build_object(
    'type', 'credit_payment', 'amount_minor', 600001,
    'source_wallet_id', pg_temp.wallet('Rekening Edit'), 'destination_wallet_id', pg_temp.wallet('Kartu Edit')
  ))
$command$, 'P0001', 'Nominal transfer melebihi sisa tagihan periode sebelumnya',
  'an edited payment still cannot exceed the previous bill');

-- Dompet yang sudah diarsipkan: selisihnya menyusul ke dompet penampung.
select public.create_wallet_with_network(jsonb_build_object(
  'workspace_id', pg_temp.ws(), 'idempotency_key', gen_random_uuid(),
  'name', 'Dompet Arsip', 'wallet_class', 'asset', 'medium', 'cash', 'opening_balance_minor', 50000
));
select pg_temp.post(jsonb_build_object(
  'type', 'expense', 'amount_minor', 20000, 'source_wallet_id', pg_temp.wallet('Dompet Arsip'),
  'category_name', 'Food', 'note', 'Jajan'
));
select public.archive_wallet(jsonb_build_object(
  'workspace_id', pg_temp.ws(), 'wallet_id', pg_temp.wallet('Dompet Arsip'),
  'destination_wallet_id', pg_temp.wallet('Rekening Edit'), 'idempotency_key', gen_random_uuid()
));
create temporary table saldo as select pg_temp.balance('Rekening Edit') as awal;
select lives_ok($command$
  select pg_temp.edit(pg_temp.tx('Jajan'), jsonb_build_object(
    'type', 'expense', 'amount_minor', 25000, 'source_wallet_id', pg_temp.wallet('Dompet Arsip'),
    'category_name', 'Food', 'note', 'Jajan'
  ))
$command$, 'a transaction from an archived wallet can change its amount');
select is(pg_temp.balance('Rekening Edit'), (select awal - 5000 from saldo),
  'the wallet that took over the balance absorbs the difference');
select lives_ok($command$
  select pg_temp.edit(pg_temp.tx('Jajan'), jsonb_build_object(
    'type', 'expense', 'amount_minor', 25000, 'source_wallet_id', pg_temp.wallet('Dompet Kecil'),
    'category_name', 'Food', 'note', 'Jajan'
  ))
$command$, 'a transaction can move out of an archived wallet');
select results_eq(
  $q$ select current_balance_minor, archived_at is not null from public.wallets
      where id = pg_temp.wallet('Dompet Arsip') $q$,
  $q$ select 0::bigint, true $q$, 'the archived wallet stays archived and empty');

-- 6. Piutang manual dari layar Piutang.
select public.create_manual_receivable(jsonb_build_object(
  'workspace_id', pg_temp.ws(), 'idempotency_key', gen_random_uuid(),
  'person', 'Sari', 'amount_minor', 80000, 'occurred_at', now(), 'source_note', 'Pinjaman'
));
create temporary table manual as select id from public.receivables where person_snapshot = 'Sari';
select lives_ok($command$
  select public.update_receivable(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'receivable_id', (select id from manual),
    'idempotency_key', gen_random_uuid(),
    'person', 'Sari Dewi', 'source_note', 'Pinjaman motor', 'amount_minor', 95000
  ))
$command$, 'a manual receivable can be edited');
select results_eq(
  $q$ select person_snapshot, source_note, remaining_minor, status::text
      from public.v_receivable_balances where id = (select id from manual) $q$,
  $q$ select 'Sari Dewi'::text, 'Pinjaman motor'::text, 95000::bigint, 'open'::text $q$,
  'the manual receivable shows its new details');
select throws_ok($command$
  select public.update_receivable(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'receivable_id', (select id from piutang),
    'idempotency_key', gen_random_uuid(), 'person', 'Budi', 'amount_minor', 999000
  ))
$command$, 'P0001', 'Nominal piutang ini mengikuti transaksi asalnya',
  'a transaction-backed receivable amount is changed through its transaction');

-- Saldo akun piutang harus sama dengan sisa piutang setelah semua pengeditan.
reset role;
select is(
  (select sum(case when tl.side = 'debit' then tl.amount_minor else -tl.amount_minor end)::bigint
   from public.transaction_lines tl
   where tl.ledger_account_id = private.get_system_account(
     (select workspace_id from public.workspace_members where user_id = '13131313-1313-4131-8131-131313131313'),
     'ACCOUNTS_RECEIVABLE')),
  (select sum(remaining_minor)::bigint from public.v_receivable_balances
   where workspace_id = (select workspace_id from public.workspace_members
                         where user_id = '13131313-1313-4131-8131-131313131313')
     and status <> 'written_off'),
  'the receivable ledger matches the outstanding receivables');
select is_empty(
  $q$ select w.name from public.wallets w
      join public.ledger_accounts la on la.wallet_id = w.id
      join public.transaction_lines tl on tl.ledger_account_id = la.id
      where w.workspace_id = (select workspace_id from public.workspace_members
                              where user_id = '13131313-1313-4131-8131-131313131313')
      group by w.id
      having w.current_balance_minor <> abs(sum(
        case when tl.side = 'debit' then tl.amount_minor else -tl.amount_minor end)) $q$,
  'every wallet balance still equals its ledger');

-- 7. Transaksi dari periode yang sudah ditutup.
update public.budget_periods
set status = 'closed', closed_at = now(), closed_by = '13131313-1313-4131-8131-131313131313'
where alias = 'Periode Edit';
set local role authenticated;
select lives_ok($command$
  select public.update_transaction_details(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'transaction_id', (select id from cicilan),
    'note', 'Laptop arsip', 'category_name', 'Lifestyle', 'benefit_scope', 'shared'
  ))
$command$, 'an installment from a closed period can still be annotated');
select throws_ok($command$
  select public.update_transaction_details(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'transaction_id', (select id from cicilan),
    'category_name', 'Lifestyle', 'occurred_at', now() + interval '5 days'
  ))
$command$, 'P0001', 'Tanggal hanya bisa dipindah di dalam periode yang sedang berjalan',
  'an installment cannot move after its period is closed');
select is((select note from public.v_transactions where id = (select id from cicilan)),
  'Laptop arsip', 'the rejected date change leaves the note alone');
select lives_ok($command$
  select public.update_transaction_details(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'transaction_id', pg_temp.tx('Makan'),
    'note', 'Makan siang', 'category_name', 'Lifestyle'
  ))
$command$, 'an ordinary transaction from a closed period can be annotated');
select is((select category_name from public.v_transactions where note = 'Makan siang'),
  'Lifestyle', 'its category follows');
select throws_ok($command$
  select pg_temp.edit(pg_temp.tx('Makan siang'), jsonb_build_object(
    'type', 'expense', 'amount_minor', 1000, 'source_wallet_id', pg_temp.wallet('Dompet Kecil'),
    'category_name', 'Food'
  ))
$command$, 'P0001', 'Only a posted transaction in the open period can be reversed',
  'the amount of a closed period stays final');

-- Talangan yang terlanjur dicatat sebagai pengeluaran di periode tertutup.
reset role;
insert into public.period_closing_snapshots (
  period_id, workspace_id, total_assets_minor, total_liabilities_minor, total_reserved_minor,
  total_budget_minor, total_income_minor, total_expense_minor, net_cashflow_minor,
  safe_to_spend_minor, generated_by
)
select id, workspace_id, 0, 0, 0, 0, 0, 500000, -500000, 0, '13131313-1313-4131-8131-131313131313'
from public.budget_periods where alias = 'Periode Edit';
create temporary table talangan as
  select v.id, v.amount_minor, (select sum(current_balance_minor) from public.wallets where workspace_id = pg_temp.ws()) as saldo
  from public.v_transactions v where v.note = 'Makan siang';
grant select on talangan to authenticated;
insert into public.budgets (workspace_id, period_id, name, allocated_minor, created_by, category_id)
select workspace_id, id, 'Anggaran Talangan', 1000, '13131313-1313-4131-8131-131313131313',
  (select id from public.categories where flow = 'expense' limit 1)
from public.budget_periods where alias = 'Periode Edit';
insert into public.transaction_budget_allocations (transaction_id, budget_id, amount_minor)
select t.id, b.id, t.amount_minor from talangan t, public.budgets b where b.name = 'Anggaran Talangan';
insert into public.period_budget_snapshots (period_id, budget_id, allocated_minor, spent_minor, remaining_minor)
select b.period_id, b.id, 1000, t.amount_minor, 1000 - t.amount_minor
from talangan t, public.budgets b where b.name = 'Anggaran Talangan';
set local role authenticated;
select throws_ok($command$
  select public.convert_expense_to_receivable(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'transaction_id', (select id from talangan)))
$command$, 'P0001', 'Receivable expense requires a debtor name', 'a receivable needs a debtor');
select lives_ok($command$
  select public.convert_expense_to_receivable(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'transaction_id', (select id from talangan),
    'note', 'Makan siang', 'recipient', 'Kantor'))
$command$, 'a closed-period expense can become a receivable');
select results_eq(
  $q$ select category_name, recipient, owed_amount_minor = amount_minor, benefit_scope is null
      from public.v_transactions where id = (select id from talangan) $q$,
  $q$ select 'Receivables'::text, 'Kantor'::text, true, true $q$, 'the transaction becomes a receivable');
select results_eq(
  $q$ select r.person_snapshot, r.original_amount_minor, r.status::text from public.receivables r
      where r.source_transaction_id = (select id from talangan) $q$,
  $q$ select 'Kantor'::text, (select amount_minor from talangan), 'open'::text $q$,
  'exactly one open receivable is created');
select is((select sum(current_balance_minor) from public.wallets where workspace_id = pg_temp.ws()),
  (select saldo from talangan), 'wallet balances stay the same');
reset role;
select results_eq(
  $q$ select total_expense_minor, net_cashflow_minor from public.period_closing_snapshots
      where period_id = (select id from public.budget_periods where alias = 'Periode Edit') $q$,
  $q$ select 500000 - amount_minor, amount_minor - 500000 from talangan $q$,
  'the closing record follows the correction');
select results_eq(
  $q$ select s.spent_minor, s.remaining_minor, c.safe_to_spend_minor
      from public.period_budget_snapshots s
      join public.period_closing_snapshots c on c.period_id = s.period_id
      join public.budgets b on b.id = s.budget_id where b.name = 'Anggaran Talangan' $q$,
  $q$ select 0::bigint, 1000::bigint, greatest(1000 - amount_minor, 0) - 1000 from talangan $q$,
  'the budget it had used is released');
select is((select count(*) from public.transaction_budget_allocations
  where transaction_id = (select id from talangan)), 0::bigint, 'the budget link is removed');
set local role authenticated;
select throws_ok($command$
  select public.convert_expense_to_receivable(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'transaction_id', (select id from talangan), 'recipient', 'Kantor'))
$command$, 'P0001', 'Posted transaction not found', 'it cannot be converted twice');

-- 8. Anggota tanpa akses tulis tetap ditolak.
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000000', true);
select throws_ok(format(
  'select public.update_receivable(%L::jsonb)',
  jsonb_build_object('workspace_id', (select workspace_id from public.budget_periods limit 1),
    'receivable_id', gen_random_uuid(), 'person', 'X')
), null, null, 'an outsider cannot edit receivables');
select ok(not has_function_privilege('anon', 'public.update_receivable(jsonb)', 'execute'),
  'anonymous callers cannot edit receivables');
select ok(not has_function_privilege('anon', 'public.update_transaction_details(jsonb)', 'execute'),
  'anonymous callers cannot edit transaction details');
select ok(not has_function_privilege('anon', 'public.convert_expense_to_receivable(jsonb)', 'execute'),
  'anonymous callers cannot convert expenses');

select * from finish();
rollback;
