begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(12);

insert into auth.users (id, email, raw_user_meta_data, created_at, updated_at)
values (
  '15151515-1515-4151-8151-151515151515',
  'notify-once-owner@example.test',
  '{"display_name":"Notify Once Owner"}'::jsonb,
  now(), now()
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '15151515-1515-4151-8151-151515151515', true);
select set_config('request.jwt.claims',
  '{"sub":"15151515-1515-4151-8151-151515151515","role":"authenticated"}', true);

-- Fungsi bantu sementara; ikut hilang saat rollback.
create function pg_temp.ws() returns uuid language sql stable as $$
  select workspace_id from public.workspace_members
  where user_id = '15151515-1515-4151-8151-151515151515'
$$;
create function pg_temp.today() returns date language sql stable as $$
  select timezone((select timezone from public.workspaces where id = pg_temp.ws()), now())::date
$$;
create function pg_temp.notified(p_type text) returns integer language sql stable as $$
  select count(*)::integer from public.notifications
  where workspace_id = pg_temp.ws() and type = p_type
$$;

insert into public.budget_periods (workspace_id, alias, start_date, end_date, status, created_by)
values (pg_temp.ws(), 'Periode Notifikasi', pg_temp.today() - 5, pg_temp.today() + 25, 'open',
  '15151515-1515-4151-8151-151515151515');

select public.create_wallet(jsonb_build_object(
  'workspace_id', pg_temp.ws(), 'idempotency_key', gen_random_uuid(),
  'name', 'Dompet Notifikasi', 'wallet_class', 'asset', 'medium', 'bank',
  'opening_balance_minor', 1000000
));

insert into public.categories (workspace_id, flow, parent_id, depth, name, is_system, created_by)
values (pg_temp.ws(), 'expense', null, 1, 'Anggaran Notifikasi', false,
  '15151515-1515-4151-8151-151515151515');

insert into public.budgets (workspace_id, period_id, category_id, allocated_minor, created_by)
select pg_temp.ws(), p.id, c.id, 10000, '15151515-1515-4151-8151-151515151515'
from public.budget_periods p, public.categories c
where p.workspace_id = pg_temp.ws() and p.alias = 'Periode Notifikasi'
  and c.workspace_id = pg_temp.ws() and c.name = 'Anggaran Notifikasi';

select public.post_transaction(jsonb_build_object(
  'workspace_id', pg_temp.ws(), 'idempotency_key', gen_random_uuid(),
  'type', 'expense', 'nature', 'planned', 'amount_minor', 25000, 'occurred_at', now(),
  'source_wallet_id', (select id from public.wallets where workspace_id = pg_temp.ws() and name = 'Dompet Notifikasi'),
  'category_name', 'Food',
  'budget_id', (select id from public.budgets where workspace_id = pg_temp.ws())
));

insert into public.reminders (workspace_id, title, due_at, created_by)
values
  (pg_temp.ws(), 'Pajak motor', now() - interval '2 days', '15151515-1515-4151-8151-151515151515'),
  (pg_temp.ws(), 'Masih lama', now() + interval '30 days', '15151515-1515-4151-8151-151515151515');

reset role;

select private.generate_due_notifications();
select is(pg_temp.notified('budget_overrun'), 1, 'an exceeded budget is announced');
select is(pg_temp.notified('reminder_due'), 1, 'only the reminder that is due is announced');

select is(
  (select title || ': ' || body from public.notifications
   where workspace_id = pg_temp.ws() and type = 'budget_overrun'),
  'Anggaran Anggaran Notifikasi lewat batas: Lewat Rp 15.000 dari batas Rp 10.000',
  'amounts are grouped the Indonesian way');
select is(private.format_date_id(date '2026-08-05') || ', ' || private.format_date_id(date '2026-12-27'),
  '5 Agu 2026, 27 Des 2026', 'months use Indonesian names');
select is(private.format_rupiah(0) || ', ' || private.format_rupiah(1234567), 'Rp 0, Rp 1.234.567',
  'rupiah is formatted with dots');

select private.generate_due_notifications();
select is(pg_temp.notified('budget_overrun') + pg_temp.notified('reminder_due'), 2,
  'running the job twice on one day adds nothing');

-- Job harian esok harinya: kunci apa pun yang memuat tanggal hari ini menjadi kunci kemarin.
update public.notifications
set dedupe_key = replace(dedupe_key, pg_temp.today()::text, (pg_temp.today() - 1)::text),
    created_at = created_at - interval '1 day'
where workspace_id = pg_temp.ws();
select private.generate_due_notifications();
select is(pg_temp.notified('budget_overrun'), 1, 'a budget that stays exceeded is not announced again the next day');
select is(pg_temp.notified('reminder_due'), 1, 'an open reminder is not announced again the next day');

update public.notifications set read_at = now() where workspace_id = pg_temp.ws();
select private.generate_due_notifications();
select is(pg_temp.notified('budget_overrun') + pg_temp.notified('reminder_due'), 2,
  'reading a notification does not bring it back');

update public.reminders set due_at = now() + interval '1 day'
where workspace_id = pg_temp.ws() and title = 'Pajak motor';
select private.generate_due_notifications();
select is(pg_temp.notified('reminder_due'), 2, 'a rescheduled reminder is announced once for its new date');

update public.reminders
set status = 'done', completed_at = now(), completed_by = '15151515-1515-4151-8151-151515151515'
where workspace_id = pg_temp.ws() and title = 'Pajak motor';
update public.reminders set due_at = now()
where workspace_id = pg_temp.ws() and title = 'Pajak motor';
select private.generate_due_notifications();
select is(pg_temp.notified('reminder_due'), 2, 'a finished reminder is not announced');

select ok(
  not has_schema_privilege('authenticated', 'private', 'usage')
  and not has_schema_privilege('anon', 'private', 'usage'),
  'only the scheduled job can generate notifications');

select * from finish();
rollback;
