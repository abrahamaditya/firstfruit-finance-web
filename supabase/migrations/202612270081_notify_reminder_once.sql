begin;

-- to_char memakai nama bulan Inggris (Aug, Dec) apa pun bahasa penggunanya.
create or replace function private.format_date_id(p_date date)
returns text
language sql
immutable
set search_path = ''
as $$
  select extract(day from p_date)::integer || ' '
    || (array['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'])
         [extract(month from p_date)::integer]
    || ' ' || extract(year from p_date)::integer;
$$;

create or replace function private.format_rupiah(p_minor bigint)
returns text
language sql
immutable
set search_path = ''
as $$
  select 'Rp ' || replace(to_char(p_minor, 'FM999,999,999,999,990'), ',', '.');
$$;

revoke all on function private.format_date_id(date) from public;
revoke all on function private.format_rupiah(bigint) from public;

-- Pengingat kalender sebelumnya memakai tanggal hari ini di dedupe_key, sehingga satu
-- pengingat yang belum ditandai selesai dikirim ulang setiap hari. Kuncinya kini tanggal
-- jatuh tempo, sama seperti tagihan langganan: cukup satu notifikasi per jatuh tempo, dan
-- muncul lagi hanya kalau tanggalnya dipindah. Selain itu hanya kalimatnya yang dirapikan.
create or replace function private.generate_due_notifications()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace public.workspaces;
  v_today date;
  v_member public.workspace_members;
  v_sub public.subscriptions;
  v_reminder public.reminders;
  v_budget record;
  v_count integer := 0;
begin
  for v_workspace in
    select * from public.workspaces where status = 'active'
  loop
    v_today := timezone(v_workspace.timezone, now())::date;

    for v_sub in
      select * from public.subscriptions
      where workspace_id = v_workspace.id
        and status = 'active'
        and next_billing_date between v_today and v_today + reminder_days_before
    loop
      insert into public.subscription_occurrences (
        workspace_id, subscription_id, billing_date, amount_minor
      ) values (
        v_workspace.id, v_sub.id, v_sub.next_billing_date, v_sub.amount_minor
      ) on conflict (subscription_id, billing_date) do nothing;

      for v_member in
        select * from public.workspace_members
        where workspace_id = v_workspace.id and status = 'active'
      loop
        insert into public.notifications (
          workspace_id, user_id, type, title, body,
          related_entity_type, related_entity_id, dedupe_key
        ) values (
          v_workspace.id, v_member.user_id, 'subscription_renewal',
          v_sub.name || ' akan ditagih',
          'Ditagih ' || private.format_date_id(v_sub.next_billing_date)
            || ', ' || private.format_rupiah(v_sub.amount_minor),
          'subscription', v_sub.id,
          'subscription-renewal:' || v_sub.id || ':' || v_sub.next_billing_date
        ) on conflict (user_id, dedupe_key) do nothing;
        if found then v_count := v_count + 1; end if;
      end loop;
    end loop;

    for v_sub in
      select * from public.subscriptions
      where workspace_id = v_workspace.id and status = 'active'
        and end_date is not null and end_date between v_today and v_today + 14
    loop
      for v_member in
        select * from public.workspace_members
        where workspace_id = v_workspace.id and status = 'active'
      loop
        insert into public.notifications (
          workspace_id, user_id, type, title, body,
          related_entity_type, related_entity_id, dedupe_key
        ) values (
          v_workspace.id, v_member.user_id, 'subscription_ending',
          v_sub.name || ' akan berakhir',
          'Berakhir ' || private.format_date_id(v_sub.end_date),
          'subscription', v_sub.id,
          'subscription-ending:' || v_sub.id || ':' || v_sub.end_date
        ) on conflict (user_id, dedupe_key) do nothing;
        if found then v_count := v_count + 1; end if;
      end loop;
    end loop;

    for v_reminder in
      select * from public.reminders
      where workspace_id = v_workspace.id and status = 'open'
        and timezone(v_workspace.timezone, due_at)::date <= v_today + 3
    loop
      for v_member in
        select * from public.workspace_members
        where workspace_id = v_workspace.id and status = 'active'
      loop
        insert into public.notifications (
          workspace_id, user_id, type, title, body,
          related_entity_type, related_entity_id, dedupe_key
        ) values (
          v_workspace.id, v_member.user_id, 'reminder_due',
          v_reminder.title,
          'Pengingat ' || private.format_date_id(timezone(v_workspace.timezone, v_reminder.due_at)::date),
          'reminder', v_reminder.id,
          'reminder:' || v_reminder.id || ':'
            || timezone(v_workspace.timezone, v_reminder.due_at)::date
        ) on conflict (user_id, dedupe_key) do nothing;
        if found then v_count := v_count + 1; end if;
      end loop;
    end loop;

    for v_budget in
      select v.*
      from public.v_budget_progress v
      join public.budget_periods p on p.id = v.period_id
      where v.workspace_id = v_workspace.id and p.status = 'open' and v.over_budget
    loop
      for v_member in
        select * from public.workspace_members
        where workspace_id = v_workspace.id and status = 'active'
      loop
        insert into public.notifications (
          workspace_id, user_id, type, title, body,
          related_entity_type, related_entity_id, dedupe_key
        )
        select
          v_workspace.id, v_member.user_id, 'budget_overrun',
          'Anggaran ' || v_budget.category_name || ' lewat batas',
          'Lewat ' || private.format_rupiah(v_budget.spent_minor - v_budget.allocated_minor)
            || ' dari batas ' || private.format_rupiah(v_budget.allocated_minor),
          'budget', v_budget.id,
          'budget-overrun:' || v_budget.id
        where not exists (
          select 1
          from public.notifications previous
          where previous.workspace_id = v_workspace.id
            and previous.user_id = v_member.user_id
            and previous.type = 'budget_overrun'
            and previous.related_entity_type = 'budget'
            and previous.related_entity_id = v_budget.id
        )
        on conflict (user_id, dedupe_key) do nothing;
        if found then v_count := v_count + 1; end if;
      end loop;
    end loop;
  end loop;
  return v_count;
end;
$$;

-- Notifikasi lama ikut memakai nama bulan Indonesia. Pemicu push hanya berjalan saat baris
-- baru masuk, jadi ini tidak mengirim apa pun.
update public.notifications
set body = replace(replace(replace(replace(body, ' May ', ' Mei '), ' Aug ', ' Agu '), ' Oct ', ' Okt '), ' Dec ', ' Des ')
where type in ('subscription_renewal', 'subscription_ending')
  and body ~ ' (May|Aug|Oct|Dec) ';

commit;
