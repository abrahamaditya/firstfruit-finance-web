begin;

-- Pengeluaran yang ternyata talangan bisa dijadikan piutang walau periodenya sudah ditutup.
-- Yang pindah hanya sisi debitnya, dari Pengeluaran ke Piutang; dompet dan tanggalnya tetap,
-- jadi saldo periode mana pun tidak berubah. Catatan penutupan periodenya ikut dikoreksi.
create or replace function public.convert_expense_to_receivable(p_payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id uuid := (p_payload ->> 'workspace_id')::uuid;
  v_transaction_id uuid := (p_payload ->> 'transaction_id')::uuid;
  v_recipient text := left(nullif(trim(p_payload ->> 'recipient'), ''), 120);
  v_note text := nullif(trim(p_payload ->> 'note'), '');
  v_category_id uuid;
  v_transaction public.transactions;
  v_budget_id uuid;
  v_spent bigint;
  v_released bigint := 0;
begin
  perform private.require_workspace_role(
    v_workspace_id,
    array['owner', 'editor']::public.workspace_role[]
  );
  if v_recipient is null then
    raise exception 'Receivable expense requires a debtor name';
  end if;

  select * into v_transaction
  from public.transactions
  where workspace_id = v_workspace_id
    and id = v_transaction_id
    and type = 'expense'
    and status = 'posted'
    and reversal_of_id is null
    and coalesce(owed_amount_minor, 0) = 0
  for update;
  if not found then
    raise exception 'Posted transaction not found';
  end if;

  v_category_id := private.ensure_category(v_workspace_id, 'expense', 'Receivables');
  perform set_config('firstfruit.internal_write', 'on', true);

  update public.transaction_lines
  set ledger_account_id = private.get_system_account(v_workspace_id, 'ACCOUNTS_RECEIVABLE'),
      category_id = null,
      memo = 'Piutang ' || v_recipient
  where workspace_id = v_workspace_id
    and transaction_id = v_transaction_id
    and side = 'debit'
    and amount_minor = v_transaction.amount_minor
    and ledger_account_id = private.get_system_account(v_workspace_id, 'EXPENSE_GENERAL');
  if not found then
    raise exception 'Posted transaction not found';
  end if;

  update public.transactions
  set category_id = v_category_id,
      category_name_snapshot = 'Receivables',
      recipient = v_recipient,
      owed_amount_minor = amount_minor,
      benefit_scope = null
  where id = v_transaction_id;

  insert into public.receivables (
    workspace_id, person_snapshot, source_transaction_id, source_type,
    source_note, original_amount_minor, created_by
  ) values (
    v_workspace_id, v_recipient, v_transaction_id, 'lent',
    coalesce(v_note, v_transaction.note, 'Talangan'), v_transaction.amount_minor, (select auth.uid())
  );

  -- Talangan akan kembali, jadi tidak lagi merealisasikan anggaran.
  for v_budget_id, v_spent in
    delete from public.transaction_budget_allocations
    where transaction_id = v_transaction_id
    returning budget_id, amount_minor
  loop
    select v_released + greatest(s.remaining_minor + v_spent, 0) - greatest(s.remaining_minor, 0)
      into v_released
    from public.period_budget_snapshots s
    where s.period_id = v_transaction.period_id and s.budget_id = v_budget_id;
    v_released := coalesce(v_released, 0);
    update public.period_budget_snapshots
    set spent_minor = spent_minor - v_spent, remaining_minor = remaining_minor + v_spent
    where period_id = v_transaction.period_id and budget_id = v_budget_id;
  end loop;
  update public.period_closing_snapshots
  set total_expense_minor = total_expense_minor - v_transaction.amount_minor,
      net_cashflow_minor = net_cashflow_minor + v_transaction.amount_minor,
      safe_to_spend_minor = safe_to_spend_minor - v_released
  where period_id = v_transaction.period_id;

  insert into public.audit_events
    (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
  values
    (v_workspace_id, (select auth.uid()), 'transaction.converted_to_receivable', 'transaction',
     v_transaction_id,
     jsonb_build_object(
       'previous_category', v_transaction.category_name_snapshot,
       'previous_recipient', v_transaction.recipient,
       'previous_benefit_scope', v_transaction.benefit_scope,
       'amount_minor', v_transaction.amount_minor
     ));

  -- Catatan dan rincian cicilannya mengikuti jalur perubahan rincian yang biasa.
  return public.update_transaction_details(
    jsonb_build_object('note', v_transaction.note)
    || (p_payload - 'benefit_scope')
    || jsonb_build_object('category_name', 'Receivables')
  );
end;
$$;

revoke all on function public.convert_expense_to_receivable(jsonb) from public;
grant execute on function public.convert_expense_to_receivable(jsonb) to authenticated;

commit;
