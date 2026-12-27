begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(20);

insert into auth.users (id, email, raw_user_meta_data, created_at, updated_at)
values (
  '14141414-1414-4141-8141-141414141414',
  'delete-linked-owner@example.test',
  '{"display_name":"Delete Linked Owner"}'::jsonb,
  now(), now()
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '14141414-1414-4141-8141-141414141414', true);
select set_config('request.jwt.claims',
  '{"sub":"14141414-1414-4141-8141-141414141414","role":"authenticated"}', true);

-- Fungsi bantu sementara; ikut hilang saat rollback.
create function pg_temp.ws() returns uuid language sql stable as $$
  select workspace_id from public.workspace_members
  where user_id = '14141414-1414-4141-8141-141414141414'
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
create function pg_temp.hapus(p_id uuid, p_key uuid default gen_random_uuid()) returns uuid language sql as $$
  select public.reverse_transaction(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'transaction_id', p_id, 'idempotency_key', p_key
  ))
$$;
-- Selisih akun Piutang di jurnal dengan sisa piutang yang masih ditagih; harus selalu nol.
create function pg_temp.selisih_piutang() returns bigint language sql stable as $$
  select coalesce((
      select sum(case when tl.side = 'debit' then tl.amount_minor else -tl.amount_minor end)
      from public.transaction_lines tl
      join public.ledger_accounts la on la.id = tl.ledger_account_id
      where la.workspace_id = pg_temp.ws() and la.system_key = 'ACCOUNTS_RECEIVABLE'
    ), 0)::bigint - coalesce((
      select sum(remaining_minor) from public.v_receivable_balances
      where workspace_id = pg_temp.ws() and status <> 'written_off'
    ), 0)::bigint
$$;

insert into public.budget_periods (workspace_id, alias, start_date, end_date, status, created_by)
select pg_temp.ws(), 'Periode Hapus', current_date - 1, current_date + 30, 'open',
  '14141414-1414-4141-8141-141414141414';

select public.create_wallet_with_network(jsonb_build_object(
  'workspace_id', pg_temp.ws(), 'idempotency_key', gen_random_uuid(),
  'name', name, 'wallet_class', class, 'medium', medium,
  'opening_balance_minor', opening
) || extra)
from (values
  ('Rekening', 'asset', 'bank', 1000000, '{}'::jsonb),
  ('Dompet Arsip', 'asset', 'cash', 50000, '{}'::jsonb),
  ('Dompet Terpakai', 'asset', 'ewallet', 0, '{}'::jsonb),
  ('Kartu', 'liability', 'credit', 600000,
   '{"previous_period_bill_minor": 600000, "credit_limit_minor": 5000000}'::jsonb),
  ('Kartu Arsip', 'liability', 'credit', 0,
   '{"previous_period_bill_minor": 0, "credit_limit_minor": 5000000}'::jsonb)
) as w(name, class, medium, opening, extra);

-- 1. Dompet dan kartu yang sudah diarsipkan.
select pg_temp.post(p) from (values
  (jsonb_build_object('type', 'expense', 'amount_minor', 20000, 'category_name', 'Food',
    'source_wallet_id', pg_temp.wallet('Dompet Arsip'), 'note', 'Jajan')),
  (jsonb_build_object('type', 'income', 'amount_minor', 15000, 'category_name', 'Salary',
    'source_wallet_id', pg_temp.wallet('Dompet Arsip'), 'note', 'Uang kaget')),
  (jsonb_build_object('type', 'expense', 'amount_minor', 25000, 'category_name', 'Food',
    'source_wallet_id', pg_temp.wallet('Kartu Arsip'), 'note', 'Belanja kartu'))
) as t(p);
select public.archive_wallet(jsonb_build_object(
  'workspace_id', pg_temp.ws(), 'wallet_id', pg_temp.wallet(name),
  'destination_wallet_id', pg_temp.wallet('Rekening'), 'idempotency_key', gen_random_uuid()
)) from (values ('Dompet Arsip'), ('Kartu Arsip')) as w(name);
create temporary table saldo as select pg_temp.balance('Rekening') as awal;

create temporary table hapus as
  select pg_temp.tx('Jajan') as id, gen_random_uuid() as kunci, null::uuid as hasil;
select lives_ok('update hapus set hasil = pg_temp.hapus(id, kunci)',
  'an expense from an archived wallet can be deleted');
select is(pg_temp.balance('Rekening'), (select awal + 20000 from saldo),
  'the refund goes to the wallet that took over the balance');
select is(pg_temp.hapus((select id from hapus), (select kunci from hapus)), (select hasil from hapus),
  'retrying the same request returns the same reversal');
select is(pg_temp.balance('Rekening'), (select awal + 20000 from saldo),
  'a retried request does not move money twice');
select lives_ok($$ select pg_temp.hapus(pg_temp.tx('Uang kaget')) $$,
  'an income into an archived wallet can be deleted');
select is(pg_temp.balance('Rekening'), (select awal + 5000 from saldo),
  'the wallet that took over the balance pays it back');
select lives_ok($$ select pg_temp.hapus(pg_temp.tx('Belanja kartu')) $$,
  'a purchase on an archived card can be deleted');
select is(pg_temp.balance('Rekening'), (select awal + 30000 from saldo),
  'the amount that had settled the card returns');
select results_eq(
  $q$ select current_balance_minor, archived_at is not null from public.wallets
      where id in (pg_temp.wallet('Dompet Arsip'), pg_temp.wallet('Kartu Arsip')) $q$,
  $q$ values (0::bigint, true), (0::bigint, true) $q$,
  'archived wallets stay archived and empty');

-- 2. Piutang yang sudah dihapuskan.
select pg_temp.post(jsonb_build_object(
  'type', 'expense', 'amount_minor', 100000, 'source_wallet_id', pg_temp.wallet('Rekening'),
  'category_name', 'Receivables', 'recipient', nama, 'owed_amount_minor', 100000, 'note', 'Talangan ' || nama
)) from (values ('Budi'), ('Cici')) as t(nama);
create temporary table piutang as
  select id, person_snapshot as nama from public.receivables where workspace_id = pg_temp.ws();
select pg_temp.post(jsonb_build_object(
  'type', 'income', 'amount_minor', 40000, 'source_wallet_id', pg_temp.wallet('Rekening'),
  'category_name', 'Reimbursement / Pelunasan Piutang', 'recipient', 'Budi',
  'settles_receivable_id', (select id from piutang where nama = 'Budi'), 'note', 'Cicil Budi'
));
select public.write_off_receivable(jsonb_build_object(
  'workspace_id', pg_temp.ws(), 'receivable_id', id, 'idempotency_key', gen_random_uuid()
)) from piutang;
select lives_ok($$ select pg_temp.hapus(pg_temp.tx('Cicil Budi')) $$,
  'a payment of a written-off receivable can be deleted');
select is((select status::text from public.receivables where id = (select id from piutang where nama = 'Budi')),
  'written_off', 'the receivable stays written off');
select is(pg_temp.selisih_piutang(), 0::bigint, 'the receivable account still matches');
select lives_ok($$ select pg_temp.hapus(pg_temp.tx('Talangan Cici')) $$,
  'the source of a written-off receivable can be deleted');
select is(pg_temp.selisih_piutang(), 0::bigint, 'the receivable account matches after deleting it');

-- 3. Cicilan yang sudah dibayar.
create temporary table cicilan as select pg_temp.post(jsonb_build_object(
  'type', 'expense', 'amount_minor', 100000, 'source_wallet_id', pg_temp.wallet('Kartu'),
  'category_name', 'Shopping', 'note', 'Laptop', 'installment_tenor_months', 6,
  'installment_paid_months', 0, 'installment_item_total_minor', 600000,
  'installment_interest_total_minor', 0, 'installment_pricing_mode', 'monthly'
)) as id;
select public.post_credit_payment_with_installments(jsonb_build_object(
  'workspace_id', pg_temp.ws(), 'idempotency_key', gen_random_uuid(), 'type', 'credit_payment',
  'nature', 'planned', 'occurred_at', now(), 'amount_minor', 150000, 'note', 'Bayar kartu',
  'source_wallet_id', pg_temp.wallet('Rekening'), 'destination_wallet_id', pg_temp.wallet('Kartu'),
  'installment_allocations', jsonb_build_array(jsonb_build_object(
    'installment_transaction_id', (select id from cicilan), 'installments_paid', 1))
));
select lives_ok($$ select pg_temp.hapus((select id from cicilan)) $$, 'a paid installment can be deleted');
select is((select count(*) from public.credit_payment_installment_allocations
  where installment_transaction_id = (select id from cicilan)), 0::bigint,
  'its payment no longer points at the deleted installment');
select ok(pg_temp.tx('Bayar kartu') is not null, 'the card payment itself stays');

-- 4. Yang tetap ditolak.
select pg_temp.post(jsonb_build_object(
  'type', 'transfer', 'amount_minor', 50000, 'source_wallet_id', pg_temp.wallet('Rekening'),
  'destination_wallet_id', pg_temp.wallet('Dompet Terpakai'), 'note', 'Isi saldo'
));
select pg_temp.post(jsonb_build_object(
  'type', 'expense', 'amount_minor', 40000, 'source_wallet_id', pg_temp.wallet('Dompet Terpakai'),
  'category_name', 'Food', 'note', 'Makan'
));
select throws_ok($$ select pg_temp.hapus(pg_temp.tx('Isi saldo')) $$, 'P0001',
  'Uang dari transaksi ini sudah terpakai, jadi menghapusnya membuat saldo dompet negatif',
  'money that was already spent cannot disappear');
select is(pg_temp.balance('Dompet Terpakai'), 10000::bigint, 'a rejected delete changes nothing');
reset role;
select ok(not has_function_privilege('anon', 'public.reverse_transaction(jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'private.reverse_posted_transaction(jsonb)', 'execute'),
  'only signed-in members can delete, and only through the public command');

select * from finish();
rollback;
