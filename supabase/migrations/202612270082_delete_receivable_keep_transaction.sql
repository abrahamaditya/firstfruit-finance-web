begin;

-- Menghapus piutang tidak menghapus transaksinya, karena uangnya memang sudah keluar.
-- Sisa yang belum dibayar pindah dari Piutang ke Pengeluaran di jurnal yang sama, jadi
-- nominal, dompet, dan tanggalnya tetap. Berlaku juga untuk periode yang sudah ditutup.
--
-- Sebelum ini piutang yang dihapus hanya diposting sebagai penyesuaian, sehingga
-- transaksinya tidak pernah terhitung sebagai pengeluaran. Piutang berstatus `written_off`
-- karena itu juga diterima; penyesuaian lamanya dibatalkan lebih dulu.
create or replace function private.release_receivable(
  p_workspace_id uuid,
  p_receivable_id uuid,
  p_category_name text,
  p_benefit_scope text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receivable public.receivables;
  v_transaction public.transactions;
  v_category_id uuid;
  v_category_name text;
  v_paid bigint;
  v_paid_at timestamptz;
  v_remaining bigint;
  v_budget_id uuid;
  v_absorbed bigint := 0;
  v_expense_account uuid := private.get_system_account(p_workspace_id, 'EXPENSE_GENERAL');
  v_receivable_account uuid := private.get_system_account(p_workspace_id, 'ACCOUNTS_RECEIVABLE');
begin
  select * into v_receivable
  from public.receivables
  where workspace_id = p_workspace_id and id = p_receivable_id and status <> 'settled'
  for update;
  if not found then
    raise exception 'Open receivable not found';
  end if;
  select * into v_transaction
  from public.transactions
  where workspace_id = p_workspace_id
    and id = v_receivable.source_transaction_id
    and type = 'expense'
    and status = 'posted'
    and reversal_of_id is null
    and owed_amount_minor = v_receivable.original_amount_minor
  for update;
  if not found then
    raise exception 'Posted transaction not found';
  end if;

  select coalesce(sum(amount_minor), 0), max(paid_at) into v_paid, v_paid_at
  from public.receivable_payments
  where receivable_id = p_receivable_id and reversed_at is null;
  v_remaining := v_receivable.original_amount_minor - v_paid;

  -- Belanja yang hanya sebagian ditalangi sudah punya kategori sendiri.
  if v_transaction.owed_amount_minor = v_transaction.amount_minor then
    v_category_name := p_category_name;
    v_category_id := private.ensure_category(p_workspace_id, 'expense', p_category_name);
  else
    v_category_name := v_transaction.category_name_snapshot;
    v_category_id := v_transaction.category_id;
    p_benefit_scope := v_transaction.benefit_scope;
  end if;

  if v_receivable.status = 'written_off' then
    perform private.post_receivable_adjustment(
      p_workspace_id, v_remaining, v_receivable.person_snapshot, 'Koreksi penghapusan piutang'
    );
  end if;

  perform set_config('firstfruit.internal_write', 'on', true);
  if v_paid = 0 then
    delete from public.transaction_lines
    where transaction_id = v_transaction.id
      and ledger_account_id = v_receivable_account and side = 'debit';
  else
    update public.transaction_lines
    set amount_minor = v_paid
    where transaction_id = v_transaction.id
      and ledger_account_id = v_receivable_account and side = 'debit';
  end if;
  update public.transaction_lines
  set amount_minor = amount_minor + v_remaining
  where transaction_id = v_transaction.id
    and ledger_account_id = v_expense_account and side = 'debit';
  if not found then
    insert into public.transaction_lines
      (transaction_id, workspace_id, ledger_account_id, side, amount_minor, category_id, memo)
    values
      (v_transaction.id, p_workspace_id, v_expense_account, 'debit', v_remaining,
       v_category_id, v_category_name);
  end if;
  update public.transactions
  set category_id = v_category_id,
      category_name_snapshot = v_category_name,
      benefit_scope = p_benefit_scope,
      owed_amount_minor = nullif(v_paid, 0)
  where id = v_transaction.id;

  -- Yang sudah dibayar tetap tercatat lunas. Tanpa pembayaran, piutangnya dilepas dari
  -- transaksi supaya transaksi itu bisa diedit, dihapus, atau dijadikan piutang lagi.
  if v_paid = 0 then
    update public.receivables
    set status = 'written_off', settled_at = null, source_transaction_id = null
    where id = p_receivable_id;
  else
    update public.receivables
    set status = 'settled', settled_at = v_paid_at, original_amount_minor = v_paid
    where id = p_receivable_id;
  end if;

  -- Anggaran dan catatan penutupan periodenya ikut menghitung pengeluaran ini.
  update public.transaction_budget_allocations
  set amount_minor = amount_minor + v_remaining
  where transaction_id = v_transaction.id
  returning budget_id into v_budget_id;
  if v_budget_id is not null then
    select greatest(remaining_minor, 0) - greatest(remaining_minor - v_remaining, 0) into v_absorbed
    from public.period_budget_snapshots
    where period_id = v_transaction.period_id and budget_id = v_budget_id;
    update public.period_budget_snapshots
    set spent_minor = spent_minor + v_remaining, remaining_minor = remaining_minor - v_remaining
    where period_id = v_transaction.period_id and budget_id = v_budget_id;
  end if;
  update public.period_closing_snapshots
  set total_expense_minor = total_expense_minor + v_remaining,
      net_cashflow_minor = net_cashflow_minor - v_remaining,
      safe_to_spend_minor = safe_to_spend_minor + coalesce(v_absorbed, 0)
  where period_id = v_transaction.period_id;

  insert into public.audit_events
    (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
  values
    (p_workspace_id, (select auth.uid()), 'receivable.deleted', 'receivable', p_receivable_id,
     jsonb_build_object(
       'transaction_id', v_transaction.id,
       'person', v_receivable.person_snapshot,
       'previous_status', v_receivable.status,
       'previous_amount_minor', v_receivable.original_amount_minor,
       'expensed_amount_minor', v_remaining
     ));
  return v_transaction.id;
end;
$$;

revoke all on function private.release_receivable(uuid, uuid, text, text) from public;

-- Mengembalikan id transaksi yang sekarang jadi pengeluaran, atau null untuk piutang manual.
create or replace function public.delete_receivable(p_payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id uuid := (p_payload ->> 'workspace_id')::uuid;
  v_receivable_id uuid := (p_payload ->> 'receivable_id')::uuid;
begin
  perform private.require_workspace_role(
    v_workspace_id,
    array['owner', 'editor']::public.workspace_role[]
  );
  if exists (
    select 1
    from public.receivables r
    join public.transactions t on t.id = r.source_transaction_id
    where r.workspace_id = v_workspace_id and r.id = v_receivable_id and t.type = 'expense'
  ) then
    return private.release_receivable(
      v_workspace_id, v_receivable_id,
      coalesce(nullif(trim(p_payload ->> 'category_name'), ''), 'Social'),
      coalesce(nullif(trim(p_payload ->> 'benefit_scope'), ''), 'other')
    );
  end if;
  -- Piutang manual tidak punya pengeluaran asal, jadi cukup dihapuskan.
  perform public.write_off_receivable(p_payload);
  return null;
end;
$$;

revoke all on function public.delete_receivable(jsonb) from public;
grant execute on function public.delete_receivable(jsonb) to authenticated;

commit;
