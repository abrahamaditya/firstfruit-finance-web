begin;

-- Pembalikan jurnal murni. `replace_transaction` tetap memakainya langsung, karena dompet arsip,
-- piutang, dan alokasinya diurus sendiri setelah penggantinya diposting.
alter function public.reverse_transaction(jsonb) rename to reverse_posted_transaction;
alter function public.reverse_posted_transaction(jsonb) set schema private;
revoke all on function private.reverse_posted_transaction(jsonb) from public, anon, authenticated;

do $$
declare
  v_definition text := pg_get_functiondef('public.replace_transaction(jsonb)'::regprocedure);
  v_updated text := replace(
    v_definition, 'public.reverse_transaction(', 'private.reverse_posted_transaction('
  );
begin
  if v_updated = v_definition then
    raise exception 'Unable to point replace_transaction at the posted reversal';
  end if;
  execute v_updated;
end;
$$;

-- Menghapus transaksi: membalik jurnalnya, lalu merapikan semua yang bergantung padanya.
create or replace function public.reverse_transaction(p_payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id uuid := (p_payload ->> 'workspace_id')::uuid;
  v_original_id uuid := (p_payload ->> 'transaction_id')::uuid;
  v_key uuid := coalesce((p_payload ->> 'idempotency_key')::uuid, gen_random_uuid());
  v_payload jsonb := p_payload || jsonb_build_object('idempotency_key', v_key);
  v_original public.transactions;
  v_reversal_id uuid;
  v_debit uuid;
  v_credit uuid;
  v_wallets jsonb;
  v_wallet jsonb;
  v_archived uuid[];
  v_balance bigint;
  v_diff bigint;
  v_forward boolean;
  v_successor uuid;
  v_goal public.savings_goals;
  v_goal_loan bigint := 0;
  v_receivable public.receivables;
  v_settled public.receivables;
  v_settled_amount bigint;
  v_constraint text;
begin
  perform private.require_workspace_role(
    v_workspace_id,
    array['owner', 'editor']::public.workspace_role[]
  );
  select * into v_original
  from public.transactions
  where workspace_id = v_workspace_id and id = v_original_id
  for update;
  -- Permintaan ulang dan transaksi yang memang tidak bisa dibalik dijawab oleh fungsi aslinya.
  if not found or v_original.status <> 'posted' or exists (
    select 1 from public.command_receipts
    where workspace_id = v_workspace_id and idempotency_key = v_key
  ) then
    return private.reverse_posted_transaction(v_payload);
  end if;

  select (max(la.wallet_id::text) filter (where tl.side = 'debit'))::uuid,
         (max(la.wallet_id::text) filter (where tl.side = 'credit'))::uuid
    into v_debit, v_credit
  from public.transaction_lines tl
  join public.ledger_accounts la
    on la.workspace_id = tl.workspace_id and la.id = tl.ledger_account_id
  where tl.workspace_id = v_workspace_id and tl.transaction_id = v_original_id;

  perform set_config('firstfruit.internal_write', 'on', true);
  if exists (
    select 1 from public.wallets
    where workspace_id = v_workspace_id and id = v_credit
      and wallet_class = 'liability' and archived_at is null
      and current_balance_minor < v_original.amount_minor
  ) then
    perform private.reconcile_credit_card_balance(v_workspace_id, v_credit);
  end if;

  perform 1 from public.wallets
  where workspace_id = v_workspace_id and id in (v_debit, v_credit)
  order by id
  for update;
  select * into v_goal
  from public.savings_goals
  where id = (
    select saving_id from public.saving_movements
    where workspace_id = v_workspace_id and transaction_id = v_original_id
      and type in ('reserve', 'transfer_in')
    order by created_at
    limit 1
  )
  for update;
  if v_goal.id is not null then
    v_goal_loan := greatest(0, v_original.amount_minor - v_goal.current_balance_minor);
    if v_goal.archived_at is null and v_goal_loan > 0 then
      raise exception 'Dana tabungan dari transfer ini sudah terpakai';
    end if;
  end if;
  select * into v_receivable
  from public.receivables
  where workspace_id = v_workspace_id and source_transaction_id = v_original_id
  limit 1;
  select r.* into v_settled
  from public.receivable_payments rp
  join public.receivables r on r.id = rp.receivable_id
  where rp.transaction_id = v_original_id and rp.reversed_at is null and r.status = 'written_off';
  select amount_minor into v_settled_amount
  from public.receivable_payments
  where transaction_id = v_original_id and reversed_at is null;

  -- Dompet arsip bersaldo nol, jadi pembalikannya bisa negatif sebelum selisihnya dipindahkan.
  -- Kekurangannya dipinjamkan dulu, lalu ditarik lagi di akhir.
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'id', w.id,
      'name', w.name,
      'class', w.wallet_class,
      'archived_at', w.archived_at,
      'balance', w.current_balance_minor,
      'loan', case
        when v_debit is distinct from v_credit and (
          (w.wallet_class = 'asset' and w.id = v_debit)
          or (w.wallet_class = 'liability' and w.id = v_credit)
        )
        then greatest(0, v_original.amount_minor - w.current_balance_minor)
        else 0 end
    )), '[]'::jsonb),
    coalesce(array_agg(w.id) filter (where w.archived_at is not null), '{}'::uuid[])
    into v_wallets, v_archived
  from public.wallets w
  where w.workspace_id = v_workspace_id and w.id in (v_debit, v_credit);

  update public.wallets
  set archived_at = null
  where workspace_id = v_workspace_id and id = any(v_archived);
  update public.ledger_accounts
  set archived_at = null
  where workspace_id = v_workspace_id and wallet_id = any(v_archived);
  update public.wallets w
  set current_balance_minor = w.current_balance_minor + (e.entry ->> 'loan')::bigint
  from jsonb_array_elements(v_wallets) as e(entry)
  where w.workspace_id = v_workspace_id
    and w.id = (e.entry ->> 'id')::uuid
    and (e.entry ->> 'loan')::bigint > 0;
  if v_goal_loan > 0 then
    update public.savings_goals
    set current_balance_minor = current_balance_minor + v_goal_loan
    where id = v_goal.id;
  end if;

  v_reversal_id := private.reverse_posted_transaction(v_payload);

  -- Piutang yang sudah dihapuskan tetap terhapus, dan jurnal penghapusannya ikut disesuaikan.
  if v_receivable.status = 'written_off' then
    perform private.post_receivable_adjustment(
      v_workspace_id, v_receivable.original_amount_minor, v_receivable.person_snapshot,
      'Koreksi penghapusan piutang'
    );
  end if;
  if v_settled.id is not null then
    update public.receivables
    set status = 'written_off', settled_at = null
    where id = v_settled.id;
    perform private.post_receivable_adjustment(
      v_workspace_id, -v_settled_amount, v_settled.person_snapshot, 'Koreksi penghapusan piutang'
    );
  end if;
  -- Pembayaran kartunya tetap ada; yang hilang hanya cicilan yang dulu dilunasinya.
  delete from public.credit_payment_installment_allocations
  where workspace_id = v_workspace_id and installment_transaction_id = v_original_id;

  -- Sisa saldo dompet arsip sudah dipindahkan saat diarsipkan, jadi selisih karena
  -- penghapusan menyusul ke dompet yang sama.
  for v_wallet in
    select e.entry from jsonb_array_elements(v_wallets) as e(entry)
    where e.entry ->> 'archived_at' is not null
    order by e.entry ->> 'id'
  loop
    select current_balance_minor - (v_wallet ->> 'balance')::bigint - (v_wallet ->> 'loan')::bigint
      into v_diff
    from public.wallets where id = (v_wallet ->> 'id')::uuid;
    if v_diff <> 0 then
      v_successor := private.archived_wallet_successor(
        v_workspace_id, (v_wallet ->> 'id')::uuid, v_archived
      );
      -- Dana keluar dari dompet arsip bila saldonya lebih, atau bila utang kartunya berkurang.
      v_forward := (v_wallet ->> 'class' = 'asset') = (v_diff > 0);
      perform public.post_transaction(jsonb_build_object(
        'workspace_id', v_workspace_id,
        'idempotency_key', gen_random_uuid(),
        'type', case
          when v_wallet ->> 'class' = 'liability' and v_diff > 0 then 'credit_payment'
          else 'transfer' end,
        'nature', 'non_recurring',
        'amount_minor', abs(v_diff),
        'occurred_at', v_original.occurred_at,
        'source_wallet_id', case when v_forward then v_wallet ->> 'id' else v_successor::text end,
        'destination_wallet_id', case when v_forward then v_successor::text else v_wallet ->> 'id' end,
        'note', 'Koreksi saldo ' || (v_wallet ->> 'name') || ' (diarsipkan)'
      ));
    end if;
  end loop;

  if v_goal.archived_at is not null then
    -- Dana tabungan arsip sudah dilepas ke dompet, jadi tidak ada lagi yang ditarik darinya.
    select v_goal.current_balance_minor + v_goal_loan - current_balance_minor into v_diff
    from public.savings_goals where id = v_goal.id;
    if v_diff > 0 then
      insert into public.saving_movements
        (workspace_id, saving_id, type, amount_minor, occurred_at, idempotency_key, created_by)
      values (
        v_workspace_id, v_goal.id, 'transfer_in', v_diff, now(), gen_random_uuid(), (select auth.uid())
      );
    end if;
    update public.savings_goals
    set current_balance_minor = v_goal.current_balance_minor
    where id = v_goal.id;
  end if;

  for v_wallet in select e.entry from jsonb_array_elements(v_wallets) as e(entry)
  loop
    select current_balance_minor - (v_wallet ->> 'loan')::bigint into v_balance
    from public.wallets where id = (v_wallet ->> 'id')::uuid;
    if v_balance < 0 then
      if v_wallet ->> 'class' = 'liability' then
        raise exception 'Belanja ini sudah terbayar, jadi menghapusnya membuat tagihan kartu negatif';
      end if;
      raise exception 'Uang dari transaksi ini sudah terpakai, jadi menghapusnya membuat saldo dompet negatif';
    end if;
    update public.wallets
    set current_balance_minor = v_balance,
        archived_at = (v_wallet ->> 'archived_at')::timestamptz
    where id = (v_wallet ->> 'id')::uuid;
    if v_wallet ->> 'archived_at' is not null then
      update public.ledger_accounts
      set archived_at = (v_wallet ->> 'archived_at')::timestamptz
      where workspace_id = v_workspace_id and wallet_id = (v_wallet ->> 'id')::uuid;
    end if;
  end loop;
  return v_reversal_id;
exception when check_violation then
  get stacked diagnostics v_constraint = constraint_name;
  if v_constraint = 'wallets_balance_nonnegative' then
    raise exception 'Saldo dompet penampung tidak cukup untuk menutup koreksi dompet arsip';
  end if;
  raise;
end;
$$;

revoke all on function public.reverse_transaction(jsonb) from public;
grant execute on function public.reverse_transaction(jsonb) to authenticated;

commit;
