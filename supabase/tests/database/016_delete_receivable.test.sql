begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(31);

insert into auth.users (id, email, raw_user_meta_data, created_at, updated_at)
values (
  '16161616-1616-4161-8161-161616161616',
  'delete-receivable-owner@example.test',
  '{"display_name":"Delete Receivable Owner"}'::jsonb,
  now(), now()
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '16161616-1616-4161-8161-161616161616', true);
select set_config('request.jwt.claims',
  '{"sub":"16161616-1616-4161-8161-161616161616","role":"authenticated"}', true);

-- Fungsi bantu sementara; ikut hilang saat rollback.
create function pg_temp.ws() returns uuid language sql stable as $$
  select workspace_id from public.workspace_members
  where user_id = '16161616-1616-4161-8161-161616161616'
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
select pg_temp.ws(), 'Periode Piutang', current_date - 1, current_date + 30, 'open',
  '16161616-1616-4161-8161-161616161616';

select public.create_wallet_with_network(jsonb_build_object(
  'workspace_id', pg_temp.ws(), 'idempotency_key', gen_random_uuid(),
  'name', name, 'wallet_class', class, 'medium', medium,
  'opening_balance_minor', opening
) || extra)
from (values
  ('Rekening', 'asset', 'bank', 1000000, '{}'::jsonb),
  ('Dompet Kecil', 'asset', 'ewallet', 0, '{}'::jsonb),
  ('Kartu', 'liability', 'credit', 600000,
   '{"previous_period_bill_minor": 600000, "credit_limit_minor": 5000000}'::jsonb)
) as w(name, class, medium, opening, extra);

create function pg_temp.piutang(p_person text) returns uuid language sql stable as $$
  select id from public.receivables where person_snapshot = p_person and workspace_id = pg_temp.ws()
$$;
create function pg_temp.hapus(p_receivable_id uuid) returns uuid language sql as $$
  select public.delete_receivable(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'receivable_id', p_receivable_id, 'idempotency_key', gen_random_uuid(),
    'category_name', 'Social', 'benefit_scope', 'other'
  ))
$$;
create function pg_temp.talangan(p_person text, p_amount bigint, p_owed bigint, p_extra jsonb default '{}')
returns uuid language sql as $$
  select pg_temp.post(jsonb_build_object(
    'type', 'expense', 'amount_minor', p_amount, 'source_wallet_id', pg_temp.wallet('Rekening'),
    'category_name', case when p_owed = p_amount then 'Receivables' else 'Food' end,
    'recipient', p_person, 'owed_amount_minor', p_owed, 'note', 'Talangan ' || p_person
  ) || p_extra)
$$;
create function pg_temp.lunasi(p_person text, p_amount bigint) returns uuid language sql as $$
  select pg_temp.post(jsonb_build_object(
    'type', 'income', 'amount_minor', p_amount, 'source_wallet_id', pg_temp.wallet('Rekening'),
    'category_name', 'Reimbursement / Pelunasan Piutang', 'recipient', p_person,
    'settles_receivable_id', pg_temp.piutang(p_person), 'note', 'Pelunasan ' || p_person
  ))
$$;

-- 1. Piutang yang belum dibayar sama sekali.
select pg_temp.talangan('Budi', 100000, 100000);
create temporary table budi as select pg_temp.piutang('Budi') as id, pg_temp.tx('Talangan Budi') as tx;
select is(pg_temp.hapus((select id from budi)), (select tx from budi),
  'deleting a receivable returns the transaction that stays');
select results_eq(
  $q$ select category_name, amount_minor, owed_amount_minor, benefit_scope, note
      from public.v_transactions where id = (select tx from budi) $q$,
  $q$ select 'Social'::text, 100000::bigint, null::bigint, 'other'::text, 'Talangan Budi'::text $q$,
  'the transaction stays and becomes a Social expense');
select is(pg_temp.balance('Rekening'), 900000::bigint, 'the wallet balance stays the same');
select is((select status::text from public.v_receivable_balances where id = (select id from budi)),
  'written_off', 'the receivable is gone from the active list');
select throws_ok($command$ select pg_temp.hapus((select id from budi)) $command$,
  null, null, 'it cannot be deleted twice');
select lives_ok($command$
  select pg_temp.edit((select tx from budi), jsonb_build_object(
    'type', 'expense', 'amount_minor', 90000, 'source_wallet_id', pg_temp.wallet('Rekening'),
    'category_name', 'Food', 'note', 'Talangan Budi'
  ))
$command$, 'the transaction can be edited afterwards');
select is(pg_temp.balance('Rekening'), 910000::bigint, 'the edit moves the wallet as usual');
select lives_ok($command$
  select public.convert_expense_to_receivable(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'transaction_id', pg_temp.tx('Talangan Budi'),
    'note', 'Talangan Budi', 'recipient', 'Budi Lagi'))
$command$, 'the expense can become a receivable again');
select lives_ok($command$ select pg_temp.hapus(pg_temp.piutang('Budi Lagi')) $command$,
  'and be released again');
select lives_ok($command$
  select public.reverse_transaction(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'transaction_id', pg_temp.tx('Talangan Budi'),
    'idempotency_key', gen_random_uuid(), 'reason', 'Uji'))
$command$, 'the released transaction can still be deleted');
select is(pg_temp.balance('Rekening'), 1000000::bigint, 'deleting it returns the money');

-- 2. Baru dibayar sebagian: hanya sisanya yang jadi pengeluaran.
select pg_temp.talangan('Sari', 80000, 80000);
create temporary table sari as select pg_temp.piutang('Sari') as id, pg_temp.tx('Talangan Sari') as tx;
select pg_temp.lunasi('Sari', 30000);
select pg_temp.hapus((select id from sari));
select results_eq(
  $q$ select amount_minor, paid_minor, status::text
      from (select original_amount_minor as amount_minor, paid_minor, status
            from public.v_receivable_balances where id = (select id from sari)) r $q$,
  $q$ select 30000::bigint, 30000::bigint, 'settled'::text $q$,
  'the paid part stays recorded as settled');
select results_eq(
  $q$ select category_name, owed_amount_minor from public.v_transactions where id = (select tx from sari) $q$,
  $q$ select 'Social'::text, 30000::bigint $q$, 'only the unpaid part becomes an expense');
select is(pg_temp.balance('Rekening'), 950000::bigint, 'the repayment is not touched');

-- 3. Belanja sendiri yang sebagian ditalangi untuk orang lain, dan memakai anggaran.
reset role;
insert into public.budgets (workspace_id, period_id, name, allocated_minor, created_by, category_id)
select workspace_id, id, 'Anggaran Makan', 100000, '16161616-1616-4161-8161-161616161616',
  (select id from public.categories where flow = 'expense' limit 1)
from public.budget_periods where alias = 'Periode Piutang';
grant select on public.transaction_budget_allocations to authenticated;
set local role authenticated;
select pg_temp.talangan('Tono', 50000, 20000, jsonb_build_object(
  'budget_id', (select id from public.budgets where name = 'Anggaran Makan')));
create temporary table tono as select pg_temp.piutang('Tono') as id, pg_temp.tx('Talangan Tono') as tx;
select is(pg_temp.hapus((select id from tono)), (select tx from tono), 'a shared purchase can be released');
select results_eq(
  $q$ select category_name, owed_amount_minor, benefit_scope from public.v_transactions
      where id = (select tx from tono) $q$,
  $q$ select 'Food'::text, null::bigint, null::text $q$, 'a shared purchase keeps its own category');
reset role;
select is((select sum(amount_minor)::bigint from public.transaction_budget_allocations
  where transaction_id = (select tx from tono)), 50000::bigint, 'its budget counts the full amount');
select results_eq(
  $q$ select count(*), sum(tl.amount_minor)::bigint from public.transaction_lines tl
      where tl.transaction_id = (select tx from tono) and tl.side = 'debit' $q$,
  $q$ select 1::bigint, 50000::bigint $q$, 'the journal keeps a single expense line');
set local role authenticated;

-- 4. Piutang manual tidak punya pengeluaran asal.
select public.create_manual_receivable(jsonb_build_object(
  'workspace_id', pg_temp.ws(), 'idempotency_key', gen_random_uuid(),
  'person', 'Dewi', 'amount_minor', 40000, 'occurred_at', now(), 'source_note', 'Pinjaman lama'
));
create temporary table dewi as select pg_temp.piutang('Dewi') as id;
select is(pg_temp.hapus((select id from dewi)), null::uuid, 'a manual receivable has no transaction to keep');
select is((select status::text from public.receivables where id = (select id from dewi)),
  'written_off', 'the manual receivable is written off');

-- 5. Piutang yang dihapus dengan cara lama ikut dibenahi.
select pg_temp.talangan('Rudi', 70000, 70000);
create temporary table rudi as select pg_temp.piutang('Rudi') as id, pg_temp.tx('Talangan Rudi') as tx;
select public.write_off_receivable(jsonb_build_object(
  'workspace_id', pg_temp.ws(), 'receivable_id', (select id from rudi), 'idempotency_key', gen_random_uuid()));
select is(pg_temp.hapus((select id from rudi)), (select tx from rudi),
  'a receivable written off the old way can still be released');

-- 6. Periode yang sudah ditutup.
select pg_temp.talangan('Nina', 25000, 25000);
create temporary table nina as select pg_temp.piutang('Nina') as id, pg_temp.tx('Talangan Nina') as tx;
reset role;
create function pg_temp.selisih(p_account text) returns bigint language sql as $$
  select coalesce(sum(case when tl.side = 'debit' then tl.amount_minor else -tl.amount_minor end), 0)::bigint
  from public.transaction_lines tl
  where tl.ledger_account_id = private.get_system_account(pg_temp.ws(), p_account)
$$;
insert into public.period_closing_snapshots (
  period_id, workspace_id, total_assets_minor, total_liabilities_minor, total_reserved_minor,
  total_budget_minor, total_income_minor, total_expense_minor, net_cashflow_minor,
  safe_to_spend_minor, generated_by
)
select id, workspace_id, 0, 0, 0, 0, 0, 500000, -500000, 0, '16161616-1616-4161-8161-161616161616'
from public.budget_periods where alias = 'Periode Piutang';
update public.budget_periods
set status = 'closed', closed_at = now(), closed_by = '16161616-1616-4161-8161-161616161616'
where alias = 'Periode Piutang';
set local role authenticated;
select is(pg_temp.hapus((select id from nina)), (select tx from nina),
  'a receivable from a closed period can be deleted');
select is((select category_name from public.v_transactions where id = (select tx from nina)),
  'Social', 'its transaction becomes a Social expense');
select lives_ok($command$
  select public.update_transaction_details(jsonb_build_object(
    'workspace_id', pg_temp.ws(), 'transaction_id', (select tx from nina),
    'note', 'Hadiah', 'category_name', 'Gift', 'benefit_scope', 'other'))
$command$, 'its category can still be changed after the period closed');
reset role;
select results_eq(
  $q$ select total_expense_minor, net_cashflow_minor from public.period_closing_snapshots
      where period_id = (select id from public.budget_periods where alias = 'Periode Piutang') $q$,
  $q$ select 525000::bigint, -525000::bigint $q$, 'the closing record follows');

-- Jurnalnya tetap cocok setelah semua penghapusan.
select is(pg_temp.selisih('ACCOUNTS_RECEIVABLE'), 0::bigint, 'nothing is left in the receivable account');
select is(pg_temp.selisih('EXPENSE_GENERAL'), (select sum(amount_minor - coalesce(owed_amount_minor, 0))::bigint
  from public.v_transactions where type::text = 'expense' and workspace_id = pg_temp.ws()),
  'the expense account equals the real expenses');
select is_empty(
  $q$ select tl.transaction_id from public.transaction_lines tl
      where tl.workspace_id = pg_temp.ws() group by tl.transaction_id
      having sum(case when tl.side = 'debit' then tl.amount_minor else -tl.amount_minor end) <> 0 $q$,
  'every journal is balanced');

-- 7. Hak akses.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000000', true);
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-000000000000","role":"authenticated"}', true);
select throws_ok(format(
  'select public.delete_receivable(%L::jsonb)',
  jsonb_build_object('workspace_id', gen_random_uuid(), 'receivable_id', gen_random_uuid())
), null, null, 'an outsider cannot delete receivables');
select ok(not has_function_privilege('anon', 'public.delete_receivable(jsonb)', 'execute'),
  'anonymous callers cannot delete receivables');
reset role;
select ok(not has_function_privilege('authenticated', 'private.release_receivable(uuid,uuid,text,text)', 'execute'),
  'the internal step is not callable directly');

select * from finish();
rollback;
