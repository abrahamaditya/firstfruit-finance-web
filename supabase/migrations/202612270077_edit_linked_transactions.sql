begin;

-- Mengedit transaksi punya dua jalur:
--   update_transaction_details  data yang bukan bagian jurnal (catatan, kategori, rincian
--                               cicilan, alokasi pembayaran); berlaku di semua periode
--   replace_transaction         nominal, dompet, atau jenisnya berubah; dibalik lalu
--                               diposting ulang, dan yang divalidasi adalah hasil akhirnya

-- Angsuran yang sudah dibayar mengikuti nominal dan tenor cicilan yang baru.
create or replace function private.reprice_installment_allocations(
  p_workspace_id uuid,
  p_transaction_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total bigint;
  v_tenor bigint;
  v_completed bigint;
  v_full bigint;
  v_allocation record;
begin
  select coalesce(ti.item_total_minor + ti.interest_total_minor, t.amount_minor * ti.tenor_months),
         ti.tenor_months, ti.completed_installments
    into v_total, v_tenor, v_completed
  from public.transactions t
  join public.transaction_installments ti
    on ti.transaction_id = t.id and ti.workspace_id = t.workspace_id
  where t.workspace_id = p_workspace_id and t.id = p_transaction_id;
  -- Angsuran sampai titik ini dibulatkan ke bawah; sesudahnya masing-masing bertambah Rp1.
  v_full := v_tenor - v_total % v_tenor;

  for v_allocation in
    select a.id, a.installments_paid, a.payment_transaction_id, payment.amount_minor as payment_minor
    from public.credit_payment_installment_allocations a
    join public.transactions payment
      on payment.id = a.payment_transaction_id and payment.workspace_id = a.workspace_id
    where a.workspace_id = p_workspace_id
      and a.installment_transaction_id = p_transaction_id
      and payment.status = 'posted'
      and payment.reversal_of_id is null
    order by payment.occurred_at, a.created_at, a.id
  loop
    if v_completed + v_allocation.installments_paid > v_tenor then
      raise exception 'Tenor cicilan tidak boleh lebih pendek dari angsuran yang sudah dibayar';
    end if;
    update public.credit_payment_installment_allocations
    set amount_minor = v_allocation.installments_paid * (v_total / v_tenor)
      + greatest(0, v_completed + v_allocation.installments_paid - v_full)
      - greatest(0, v_completed - v_full)
    where id = v_allocation.id;
    if (
      select sum(amount_minor) from public.credit_payment_installment_allocations
      where payment_transaction_id = v_allocation.payment_transaction_id
    ) > v_allocation.payment_minor then
      raise exception 'Pembayaran kartu untuk cicilan ini lebih kecil dari angsuran barunya. Ubah dulu nominal pembayarannya';
    end if;
    v_completed := v_completed + v_allocation.installments_paid;
  end loop;
end;
$$;

-- Penyesuaian piutang tanpa dompet: positif menambah piutang, negatif menguranginya.
create or replace function private.post_receivable_adjustment(
  p_workspace_id uuid,
  p_delta_minor bigint,
  p_person text,
  p_note text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_transaction_id uuid := gen_random_uuid();
  v_period_id uuid;
begin
  if p_delta_minor = 0 then
    return;
  end if;
  select id into v_period_id
  from public.budget_periods
  where workspace_id = p_workspace_id and status = 'open'
  for share;
  if v_period_id is null then
    raise exception 'Workspace has no open period';
  end if;
  perform set_config('firstfruit.internal_write', 'on', true);
  insert into public.transactions (
    id, workspace_id, type, nature, amount_minor, occurred_at, period_id,
    recipient, note, idempotency_key, created_by
  ) values (
    v_transaction_id, p_workspace_id, 'adjustment', 'non_recurring', abs(p_delta_minor),
    now(), v_period_id, p_person, p_note, gen_random_uuid(), (select auth.uid())
  );
  insert into public.transaction_lines
    (transaction_id, workspace_id, ledger_account_id, side, amount_minor, memo)
  values
    (v_transaction_id, p_workspace_id,
     private.get_system_account(p_workspace_id, 'ACCOUNTS_RECEIVABLE'),
     (case when p_delta_minor > 0 then 'debit' else 'credit' end)::public.ledger_side,
     abs(p_delta_minor), p_note),
    (v_transaction_id, p_workspace_id,
     private.get_system_account(p_workspace_id, 'EQUITY_BALANCE_ADJUSTMENT'),
     (case when p_delta_minor > 0 then 'credit' else 'debit' end)::public.ledger_side,
     abs(p_delta_minor), p_note);
end;
$$;

-- Dompet yang menerima sisa saldo saat dompet lain diarsipkan.
create or replace function private.archived_wallet_successor(
  p_workspace_id uuid,
  p_wallet_id uuid,
  p_excluded uuid[]
)
returns uuid
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  v_id uuid := p_wallet_id;
begin
  for v_step in 1..20 loop
    select (
      select (metadata ->> 'destination_wallet_id')::uuid
      from public.audit_events
      where workspace_id = p_workspace_id and action = 'wallet.archived' and entity_id = v_id
      order by created_at desc
      limit 1
    ) into v_id;
    exit when v_id is null;
    if exists (
      select 1 from public.wallets
      where workspace_id = p_workspace_id and id = v_id and id <> all(p_excluded)
        and wallet_class = 'asset' and archived_at is null
    ) then
      return v_id;
    end if;
  end loop;
  select id into v_id
  from public.wallets
  where workspace_id = p_workspace_id and id <> all(p_excluded)
    and wallet_class = 'asset' and archived_at is null
  order by created_at
  limit 1;
  if v_id is null then
    raise exception 'Tidak ada dompet aktif untuk menampung koreksi saldo dompet arsip';
  end if;
  return v_id;
end;
$$;

revoke all on function private.reprice_installment_allocations(uuid, uuid) from public;
revoke all on function private.post_receivable_adjustment(uuid, bigint, text, text) from public;
revoke all on function private.archived_wallet_successor(uuid, uuid, uuid[]) from public;

create or replace function public.replace_transaction(p_payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id uuid := (p_payload ->> 'workspace_id')::uuid;
  v_original_id uuid := (p_payload ->> 'transaction_id')::uuid;
  v_key uuid := coalesce((p_payload ->> 'idempotency_key')::uuid, gen_random_uuid());
  v_placeholder uuid := gen_random_uuid();
  v_existing_id uuid;
  v_is_new boolean;
  v_original public.transactions;
  v_reversal_id uuid;
  v_replacement_id uuid;
  v_replacement jsonb := coalesce(p_payload -> 'replacement', '{}'::jsonb);
  v_type text := v_replacement ->> 'type';
  v_amount bigint := (v_replacement ->> 'amount_minor')::bigint;
  v_new_source uuid := nullif(v_replacement ->> 'source_wallet_id', '')::uuid;
  v_new_destination uuid := nullif(v_replacement ->> 'destination_wallet_id', '')::uuid;
  v_new_saving uuid := nullif(v_replacement ->> 'saving_id', '')::uuid;
  v_old_debit uuid;
  v_old_credit uuid;
  v_has_payments boolean;
  v_checks_bill boolean;
  v_wallets jsonb;
  v_wallet jsonb;
  v_archived uuid[];
  v_balance bigint;
  v_diff bigint;
  v_forward boolean;
  v_successor uuid;
  v_goal public.savings_goals;
  v_goal_loan bigint := 0;
  v_reserved bigint;
  v_saving_wallet uuid;
  v_shortfall bigint;
  v_receivable public.receivables;
  v_new_receivable public.receivables;
  v_keep_receivable boolean := false;
  v_paid bigint := 0;
  v_settled public.receivables;
  v_settled_paid bigint;
begin
  perform private.require_workspace_role(
    v_workspace_id,
    array['owner', 'editor']::public.workspace_role[]
  );
  select result_entity_id, is_new
    into v_existing_id, v_is_new
  from private.claim_command(v_workspace_id, v_key, 'replace_transaction', p_payload, v_placeholder);
  if not v_is_new then
    return v_existing_id;
  end if;

  select * into v_original
  from public.transactions
  where id = v_original_id
    and workspace_id = v_workspace_id
    and status = 'posted'
    and reversal_of_id is null
  for update;
  if not found then
    raise exception 'Posted transaction not found';
  end if;

  select (max(la.wallet_id::text) filter (where tl.side = 'debit'))::uuid,
         (max(la.wallet_id::text) filter (where tl.side = 'credit'))::uuid
    into v_old_debit, v_old_credit
  from public.transaction_lines tl
  join public.ledger_accounts la
    on la.workspace_id = tl.workspace_id and la.id = tl.ledger_account_id
  where tl.workspace_id = v_workspace_id and tl.transaction_id = v_original_id;

  -- Pembayaran kartu yang dialokasikan ke cicilan ini ikut pindah ke penggantinya, jadi
  -- penggantinya harus tetap cicilan di kartu yang sama.
  v_has_payments := exists (
    select 1
    from public.credit_payment_installment_allocations a
    join public.transactions payment
      on payment.id = a.payment_transaction_id and payment.workspace_id = a.workspace_id
    where a.workspace_id = v_workspace_id
      and a.installment_transaction_id = v_original_id
      and payment.status = 'posted'
      and payment.reversal_of_id is null
  );
  if v_has_payments and (
    v_type is distinct from 'expense'
    or nullif(v_replacement ->> 'installment_tenor_months', '') is null
    or v_new_source is distinct from v_old_credit
  ) then
    raise exception 'Cicilan ini sudah punya pembayaran, jadi harus tetap cicilan di kartu yang sama';
  end if;

  v_replacement := v_replacement || jsonb_build_object(
    'workspace_id', v_workspace_id,
    'idempotency_key', gen_random_uuid(),
    'split_bill_id', v_original.split_bill_id
  );
  perform set_config('firstfruit.internal_write', 'on', true);

  -- Saldo kartu lama bisa menyimpang dari tagihannya; luruskan dulu bila jurnal berikut
  -- bergantung padanya.
  v_checks_bill := coalesce(v_type = 'credit_payment' and not (
    v_original.type = 'credit_payment'
    and v_new_destination is not distinct from v_old_debit
    and (
      v_amount <= v_original.amount_minor
      or exists (select 1 from public.wallets where id = v_old_debit and archived_at is not null)
    )
  ), false);
  if v_checks_bill then
    perform private.reconcile_credit_card_balance(v_workspace_id, v_new_destination);
  end if;
  if exists (
    select 1 from public.wallets
    where workspace_id = v_workspace_id and id = v_old_credit
      and wallet_class = 'liability' and archived_at is null
      and current_balance_minor < v_original.amount_minor
  ) then
    perform private.reconcile_credit_card_balance(v_workspace_id, v_old_credit);
  end if;

  perform 1 from public.wallets
  where workspace_id = v_workspace_id and id in (v_old_debit, v_old_credit)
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
  end if;

  -- Uang yang masuk lewat transaksi ini mungkin sudah terpakai, sehingga pembalikannya
  -- membuat saldo sementara negatif. Kekurangannya dipinjamkan selama penggantian lalu
  -- ditarik lagi; saldo akhirnya tetap tidak boleh negatif. Dompet arsip saldonya nol, jadi
  -- nominal barunya juga dipinjami sampai selisihnya dipindahkan di bawah.
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'id', w.id,
      'name', w.name,
      'class', w.wallet_class,
      'archived_at', w.archived_at,
      'balance', w.current_balance_minor,
      'loan', case
        when (w.wallet_class = 'asset' and w.id = v_old_debit)
          or (w.wallet_class = 'liability' and w.id = v_old_credit)
        then greatest(0, v_original.amount_minor - w.current_balance_minor)
        else 0 end
        + case
          when w.archived_at is not null and (w.wallet_class = 'asset' or v_type = 'credit_payment')
          then coalesce(v_amount, 0)
          else 0 end
    )), '[]'::jsonb),
    coalesce(array_agg(w.id) filter (where w.archived_at is not null), '{}'::uuid[])
    into v_wallets, v_archived
  from public.wallets w
  where w.workspace_id = v_workspace_id and w.id in (v_old_debit, v_old_credit);

  -- post_transaction membandingkan dana tabungan dengan saldo dompet sementara. Longgarkan
  -- di sini; pemeriksaan sebenarnya dilakukan setelah pinjaman ditarik.
  if v_new_saving is not null and v_new_destination = v_old_debit then
    select wallet_id into v_saving_wallet
    from public.savings_goals
    where workspace_id = v_workspace_id and id = v_new_saving;
    select greatest(0, coalesce((
        select sum(s.current_balance_minor)
        from public.savings_goals s
        where s.workspace_id = w.workspace_id and s.wallet_id = w.id and s.archived_at is null
      ), 0) - w.current_balance_minor)
      into v_shortfall
    from public.wallets w
    where w.workspace_id = v_workspace_id and w.id = v_saving_wallet;
    select coalesce(sum(s.current_balance_minor), 0) into v_reserved
    from public.savings_goals s
    where s.workspace_id = v_workspace_id and s.wallet_id = v_new_destination and s.archived_at is null;
    select jsonb_agg(case
        when (e.entry ->> 'id')::uuid = v_new_destination
        then jsonb_set(e.entry, '{loan}', to_jsonb((e.entry ->> 'loan')::bigint + v_reserved
          + coalesce(v_goal.current_balance_minor, 0) + v_goal_loan + v_amount))
        else e.entry end)
      into v_wallets
    from jsonb_array_elements(v_wallets) as e(entry);
  end if;

  -- Dompet dan tabungan yang sudah diarsipkan dibuka sementara agar transaksinya bisa
  -- diposting ulang di tempat semula.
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
  if v_goal.id is not null then
    update public.savings_goals
    set current_balance_minor = current_balance_minor + v_goal_loan,
        archived_at = case when v_new_saving = v_goal.id then null else archived_at end,
        wallet_id = case
          when v_new_saving = v_goal.id and v_new_destination = v_old_debit then v_old_debit
          else wallet_id end
    where id = v_goal.id;
  end if;

  -- Piutang tetap memakai baris yang sama agar pembayaran yang sudah masuk tidak lepas.
  select * into v_receivable
  from public.receivables
  where workspace_id = v_workspace_id and source_transaction_id = v_original_id
  order by created_at
  limit 1
  for update;
  if found then
    v_keep_receivable := true;
    select coalesce(sum(amount_minor) filter (where reversed_at is null), 0) into v_paid
    from public.receivable_payments
    where receivable_id = v_receivable.id;
    update public.receivables set source_transaction_id = null where id = v_receivable.id;
  end if;
  -- Pelunasan untuk piutang yang sisanya sudah dihapuskan tidak boleh menghidupkannya lagi.
  select r.* into v_settled
  from public.receivable_payments rp
  join public.receivables r on r.id = rp.receivable_id
  where rp.transaction_id = v_original_id and rp.reversed_at is null and r.status = 'written_off';
  if found then
    select coalesce(sum(amount_minor) filter (where reversed_at is null), 0) into v_settled_paid
    from public.receivable_payments
    where receivable_id = v_settled.id;
  end if;

  v_reversal_id := public.reverse_transaction(jsonb_build_object(
    'workspace_id', v_workspace_id,
    'transaction_id', v_original_id,
    'idempotency_key', gen_random_uuid(),
    'reason', coalesce(nullif(trim(p_payload ->> 'reason'), ''), 'Diganti dengan transaksi yang diperbarui')
  ));

  if v_checks_bill
     and v_amount > private.credit_card_previous_bill_remaining(v_workspace_id, v_new_destination) then
    raise exception 'Nominal transfer melebihi sisa tagihan periode sebelumnya';
  end if;
  v_replacement_id := public.post_transaction(v_replacement - 'installment_allocations');
  if v_type = 'credit_payment' then
    perform private.allocate_credit_payment_installments(
      v_workspace_id, v_replacement_id, v_new_destination, v_amount,
      coalesce(v_replacement -> 'installment_allocations', '[]'::jsonb)
    );
  end if;
  if v_has_payments then
    update public.credit_payment_installment_allocations a
    set installment_transaction_id = v_replacement_id
    from public.transactions payment
    where a.workspace_id = v_workspace_id
      and a.installment_transaction_id = v_original_id
      and payment.id = a.payment_transaction_id
      and payment.workspace_id = a.workspace_id
      and payment.status = 'posted'
      and payment.reversal_of_id is null;
    perform private.reprice_installment_allocations(v_workspace_id, v_replacement_id);
  end if;

  if v_keep_receivable then
    select * into v_new_receivable
    from public.receivables
    where workspace_id = v_workspace_id and source_transaction_id = v_replacement_id;
    if found then
      if v_new_receivable.original_amount_minor < v_paid then
        raise exception 'Nominal piutang tidak boleh lebih kecil dari yang sudah dibayar';
      end if;
      delete from public.receivables where id = v_new_receivable.id;
      update public.receivables
      set person_snapshot = v_new_receivable.person_snapshot,
          source_transaction_id = v_replacement_id,
          source_type = v_new_receivable.source_type,
          source_note = v_new_receivable.source_note,
          original_amount_minor = v_new_receivable.original_amount_minor,
          status = case
            when v_receivable.status = 'written_off' then v_receivable.status
            when v_paid = 0 then 'open'::public.receivable_status
            when v_paid < v_new_receivable.original_amount_minor then 'partial'::public.receivable_status
            else 'settled'::public.receivable_status end,
          settled_at = case
            when v_receivable.status <> 'written_off'
              and v_paid >= v_new_receivable.original_amount_minor then coalesce(settled_at, now())
            else null end
      where id = v_receivable.id;
    elsif v_paid > 0 then
      raise exception 'Piutang ini sudah ada pembayarannya, jadi transaksinya harus tetap berkategori Receivables';
    else
      update public.receivables
      set source_transaction_id = v_original_id, status = 'written_off', settled_at = null
      where id = v_receivable.id;
    end if;
    -- Penghapusan piutang yang sudah dijurnal mengikuti nominal barunya.
    if v_receivable.status = 'written_off' then
      perform private.post_receivable_adjustment(
        v_workspace_id,
        v_receivable.original_amount_minor - coalesce(v_new_receivable.original_amount_minor, 0),
        v_receivable.person_snapshot, 'Koreksi penghapusan piutang'
      );
    end if;
  end if;
  if v_settled.id is not null then
    select coalesce(sum(amount_minor) filter (where reversed_at is null), 0) into v_paid
    from public.receivable_payments
    where receivable_id = v_settled.id;
    update public.receivables
    set status = 'written_off', settled_at = null
    where id = v_settled.id;
    perform private.post_receivable_adjustment(
      v_workspace_id, v_paid - v_settled_paid, v_settled.person_snapshot, 'Koreksi penghapusan piutang'
    );
  end if;

  -- Sisa saldo dompet arsip sudah dipindahkan saat diarsipkan. Selisih karena pengeditan
  -- menyusul ke dompet yang sama supaya tidak ada uang yang tertinggal di sana.
  for v_wallet in
    select e.entry from jsonb_array_elements(v_wallets) as e(entry)
    where e.entry ->> 'archived_at' is not null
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
        'occurred_at', v_replacement ->> 'occurred_at',
        'source_wallet_id', case when v_forward then v_wallet ->> 'id' else v_successor::text end,
        'destination_wallet_id', case when v_forward then v_successor::text else v_wallet ->> 'id' end,
        'note', 'Koreksi saldo ' || (v_wallet ->> 'name') || ' (diarsipkan)'
      ));
    end if;
  end loop;

  if v_goal.id is not null then
    select current_balance_minor into v_balance from public.savings_goals where id = v_goal.id;
    if v_goal.archived_at is not null then
      -- Dana tabungan arsip sudah dilepas ke dompet, jadi selisihnya ikut dilepas.
      v_diff := v_balance - v_goal_loan - v_goal.current_balance_minor;
      if v_diff <> 0 then
        insert into public.saving_movements
          (workspace_id, saving_id, type, amount_minor, occurred_at, idempotency_key, created_by)
        values (
          v_workspace_id, v_goal.id,
          (case when v_diff > 0 then 'release' else 'transfer_in' end)::public.saving_movement_type,
          abs(v_diff), now(), gen_random_uuid(), (select auth.uid())
        );
      end if;
      v_balance := v_goal.current_balance_minor + v_goal_loan;
    elsif v_balance < v_goal_loan then
      raise exception 'Dana tabungan dari transfer ini sudah terpakai';
    end if;
    update public.savings_goals
    set current_balance_minor = v_balance - v_goal_loan,
        wallet_id = v_goal.wallet_id,
        archived_at = v_goal.archived_at
    where id = v_goal.id;
  end if;

  for v_wallet in select e.entry from jsonb_array_elements(v_wallets) as e(entry)
  loop
    select current_balance_minor - (v_wallet ->> 'loan')::bigint into v_balance
    from public.wallets where id = (v_wallet ->> 'id')::uuid;
    if v_balance < 0 then
      raise exception 'Saldo wallet tidak mencukupi';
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

  if v_saving_wallet is not null and exists (
    select 1
    from public.wallets w
    where w.workspace_id = v_workspace_id
      and w.id = v_saving_wallet
      and w.current_balance_minor + v_shortfall < (
        select coalesce(sum(s.current_balance_minor), 0)
        from public.savings_goals s
        where s.workspace_id = w.workspace_id and s.wallet_id = w.id and s.archived_at is null
      )
  ) then
    raise exception 'Reserved savings exceed destination wallet balance';
  end if;

  update public.transactions
  set replaced_by_id = v_replacement_id
  where id = v_original_id;

  update public.command_receipts
  set result_entity_id = v_replacement_id
  where workspace_id = v_workspace_id and idempotency_key = v_key;

  insert into public.audit_events
    (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
  values
    (v_workspace_id, (select auth.uid()), 'transaction.replaced', 'transaction', v_original_id,
     jsonb_build_object('reversal_id', v_reversal_id, 'replacement_id', v_replacement_id));
  return v_replacement_id;
end;
$$;

revoke all on function public.replace_transaction(jsonb) from public;
grant execute on function public.replace_transaction(jsonb) to authenticated;

-- Mengubah data yang bukan bagian jurnal tanpa memposting ulang, sehingga tetap bisa dipakai
-- untuk periode tertutup, dompet arsip, dan transaksi yang ditautkan ke transaksi lain.
create or replace function public.update_transaction_details(p_payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id uuid := (p_payload ->> 'workspace_id')::uuid;
  v_transaction_id uuid := (p_payload ->> 'transaction_id')::uuid;
  v_note text := nullif(trim(p_payload ->> 'note'), '');
  v_category_name text := nullif(trim(p_payload ->> 'category_name'), '');
  v_category_id uuid;
  v_recipient text := left(nullif(trim(p_payload ->> 'recipient'), ''), 120);
  v_occurred_at timestamptz := nullif(p_payload ->> 'occurred_at', '')::timestamptz;
  v_benefit_scope text := nullif(trim(p_payload ->> 'benefit_scope'), '');
  v_item_total bigint := nullif(p_payload ->> 'item_total_minor', '')::bigint;
  v_interest_total bigint := coalesce(nullif(p_payload ->> 'interest_total_minor', '')::bigint, 0);
  v_pricing_mode text := coalesce(nullif(p_payload ->> 'pricing_mode', ''), 'monthly');
  v_total bigint;
  v_tenor smallint;
  v_initial_paid smallint;
  v_timezone text;
  v_transaction public.transactions;
  v_installment public.transaction_installments;
begin
  perform private.require_workspace_role(
    v_workspace_id,
    array['owner', 'editor']::public.workspace_role[]
  );

  select * into v_transaction
  from public.transactions
  where workspace_id = v_workspace_id
    and id = v_transaction_id
    and type <> 'adjustment'
    and status = 'posted'
    and reversal_of_id is null
  for update;
  if not found then
    raise exception 'Posted transaction not found';
  end if;

  select timezone into v_timezone from public.workspaces where id = v_workspace_id;
  if v_occurred_at is null
     or timezone(v_timezone, v_occurred_at)::date = timezone(v_timezone, v_transaction.occurred_at)::date then
    v_occurred_at := v_transaction.occurred_at;
  elsif not exists (
    select 1 from public.budget_periods p
    where p.id = v_transaction.period_id
      and p.status = 'open'
      and timezone(v_timezone, v_occurred_at)::date between p.start_date and p.end_date
  ) then
    raise exception 'Tanggal hanya bisa dipindah di dalam periode yang sedang berjalan';
  end if;

  -- Transfer dan pembayaran kartu memakai tag tetap, bukan kategori.
  v_category_id := v_transaction.category_id;
  if v_transaction.type not in ('expense', 'income') or v_category_name is null then
    v_category_name := v_transaction.category_name_snapshot;
  elsif v_category_name is distinct from v_transaction.category_name_snapshot then
    v_category_id := private.ensure_category(
      v_workspace_id, v_transaction.type::text::public.flow_type, v_category_name
    );
  end if;
  if v_transaction.owed_amount_minor is not null and v_recipient is null then
    raise exception 'Receivable expense requires a debtor name';
  end if;
  v_recipient := coalesce(v_recipient, v_transaction.recipient);

  perform set_config('firstfruit.internal_write', 'on', true);
  update public.transactions
  set note = v_note,
      category_id = v_category_id,
      category_name_snapshot = v_category_name,
      recipient = v_recipient,
      occurred_at = v_occurred_at,
      benefit_scope = case
        when type = 'expense' and v_benefit_scope is not null then v_benefit_scope
        else benefit_scope end
  where id = v_transaction_id;
  if v_category_name is distinct from v_transaction.category_name_snapshot then
    update public.transaction_lines
    set category_id = v_category_id, memo = v_category_name
    where workspace_id = v_workspace_id
      and transaction_id = v_transaction_id
      and ledger_account_id in (
        private.get_system_account(v_workspace_id, 'EXPENSE_GENERAL'),
        private.get_system_account(v_workspace_id, 'INCOME_GENERAL')
      );
  end if;
  if v_transaction.owed_amount_minor is not null then
    update public.receivables
    set person_snapshot = v_recipient,
        source_note = coalesce(v_note, v_category_name, source_note)
    where workspace_id = v_workspace_id and source_transaction_id = v_transaction_id;
  end if;
  if v_occurred_at <> v_transaction.occurred_at then
    update public.receivables r
    set settled_at = v_occurred_at
    from public.receivable_payments rp
    where rp.transaction_id = v_transaction_id
      and rp.reversed_at is null
      and r.id = rp.receivable_id
      and r.settled_at = v_transaction.occurred_at;
    update public.receivable_payments
    set paid_at = v_occurred_at
    where transaction_id = v_transaction_id;
    update public.saving_movements
    set occurred_at = v_occurred_at
    where transaction_id = v_transaction_id;
  end if;

  select * into v_installment
  from public.transaction_installments
  where workspace_id = v_workspace_id and transaction_id = v_transaction_id
  for update;
  if found and v_item_total is not null then
    v_tenor := coalesce(nullif(p_payload ->> 'tenor_months', '')::smallint, v_installment.tenor_months);
    v_initial_paid := coalesce(
      nullif(p_payload ->> 'initial_paid_months', '')::smallint, v_installment.completed_installments
    );
    v_total := v_item_total + v_interest_total;
    if v_tenor = v_installment.tenor_months
       and v_initial_paid = v_installment.completed_installments
       and (
         v_total = coalesce(
           v_installment.item_total_minor + v_installment.interest_total_minor,
           v_transaction.amount_minor * v_installment.tenor_months
         )
         or not exists (
           select 1
           from public.credit_payment_installment_allocations a
           join public.transactions payment
             on payment.id = a.payment_transaction_id and payment.workspace_id = a.workspace_id
           where a.workspace_id = v_workspace_id
             and a.installment_transaction_id = v_transaction_id
             and payment.status = 'posted'
             and payment.reversal_of_id is null
         )
       ) then
      perform public.update_installment_pricing(jsonb_build_object(
        'workspace_id', v_workspace_id,
        'transaction_id', v_transaction_id,
        'item_total_minor', v_item_total,
        'interest_total_minor', v_interest_total,
        'pricing_mode', v_pricing_mode
      ));
    else
      -- Tenor dan angsuran awal hanya menentukan tagihan berikutnya. Angsuran yang sudah
      -- diposting tidak berubah, jadi nominal per bulannya harus tetap cocok; selisih Rp1
      -- berasal dari cicilan lama yang dulu dibulatkan ke atas.
      if v_tenor not between 2 and 120 or v_initial_paid not between 0 and v_tenor - 1 then
        raise exception 'Completed installments must be at least zero and lower than the tenor';
      end if;
      if v_item_total <= 0 or v_interest_total < 0 or v_pricing_mode not in ('monthly', 'item_total')
         or (v_pricing_mode = 'monthly' and v_total <> v_transaction.amount_minor * v_tenor)
         or abs(v_transaction.amount_minor - v_total / v_tenor
           - (case when v_initial_paid + 1 > v_tenor - v_total % v_tenor then 1 else 0 end)) > 1 then
        raise exception 'Harga, bunga, dan tenornya tidak cocok dengan cicilan per bulan yang sudah tercatat';
      end if;
      update public.transaction_installments
      set tenor_months = v_tenor,
          completed_installments = v_initial_paid,
          item_total_minor = v_item_total,
          interest_total_minor = v_interest_total,
          pricing_mode = v_pricing_mode
      where workspace_id = v_workspace_id and transaction_id = v_transaction_id;
      perform private.reprice_installment_allocations(v_workspace_id, v_transaction_id);
    end if;
  end if;

  if v_transaction.type = 'credit_payment'
     and jsonb_typeof(p_payload -> 'installment_allocations') = 'array' then
    perform public.update_credit_payment_installments(p_payload);
  end if;

  insert into public.audit_events
    (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
  values
    (v_workspace_id, (select auth.uid()), 'transaction.details_updated', 'transaction', v_transaction_id,
     jsonb_build_object(
       'previous_note', v_transaction.note,
       'previous_category', v_transaction.category_name_snapshot,
       'previous_occurred_at', v_transaction.occurred_at,
       'previous_tenor_months', v_installment.tenor_months
     ));
  return v_transaction_id;
end;
$$;

revoke all on function public.update_transaction_details(jsonb) from public;
grant execute on function public.update_transaction_details(jsonb) to authenticated;

-- Nama dan sumber piutang selalu boleh dikoreksi. Nominal hanya untuk piutang manual;
-- selisihnya diposting sebagai penyesuaian sehingga jurnal awal tidak berubah.
create or replace function public.update_receivable(p_payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id uuid := (p_payload ->> 'workspace_id')::uuid;
  v_receivable_id uuid := (p_payload ->> 'receivable_id')::uuid;
  v_key uuid := coalesce((p_payload ->> 'idempotency_key')::uuid, gen_random_uuid());
  v_existing_id uuid;
  v_is_new boolean;
  v_person text := left(nullif(trim(p_payload ->> 'person'), ''), 120);
  v_source_note text := nullif(trim(p_payload ->> 'source_note'), '');
  v_receivable public.receivables;
  v_amount bigint;
  v_delta bigint;
  v_paid bigint;
begin
  perform private.require_workspace_role(
    v_workspace_id,
    array['owner', 'editor']::public.workspace_role[]
  );
  select result_entity_id, is_new
    into v_existing_id, v_is_new
  from private.claim_command(v_workspace_id, v_key, 'update_receivable', p_payload, v_receivable_id);
  if not v_is_new then
    return v_existing_id;
  end if;
  if v_person is null then
    raise exception 'Nama orang wajib diisi';
  end if;

  select * into v_receivable
  from public.receivables
  where id = v_receivable_id and workspace_id = v_workspace_id and status <> 'written_off'
  for update;
  if not found then
    raise exception 'Receivable is unavailable';
  end if;

  v_amount := coalesce(
    nullif(p_payload ->> 'amount_minor', '')::bigint,
    v_receivable.original_amount_minor
  );
  v_delta := v_amount - v_receivable.original_amount_minor;
  select coalesce(sum(amount_minor) filter (where reversed_at is null), 0) into v_paid
  from public.receivable_payments
  where receivable_id = v_receivable_id;

  perform set_config('firstfruit.internal_write', 'on', true);
  if v_delta <> 0 then
    if v_receivable.source_type <> 'manual' then
      raise exception 'Nominal piutang ini mengikuti transaksi asalnya';
    end if;
    if v_amount <= 0 then
      raise exception 'Receivable amount must be positive';
    end if;
    if v_amount < v_paid then
      raise exception 'Nominal piutang tidak boleh lebih kecil dari yang sudah dibayar';
    end if;
    perform private.post_receivable_adjustment(
      v_workspace_id, v_delta, v_person, 'Koreksi nominal piutang'
    );
  end if;

  update public.receivables
  set person_snapshot = v_person,
      source_note = coalesce(v_source_note, source_note),
      original_amount_minor = v_amount,
      status = case
        when v_paid = 0 then 'open'::public.receivable_status
        when v_paid < v_amount then 'partial'::public.receivable_status
        else 'settled'::public.receivable_status end,
      settled_at = case when v_paid >= v_amount then coalesce(settled_at, now()) else null end
  where id = v_receivable_id;
  update public.transactions
  set recipient = v_person
  where workspace_id = v_workspace_id and id = v_receivable.source_transaction_id;

  insert into public.audit_events
    (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
  values
    (v_workspace_id, (select auth.uid()), 'receivable.updated', 'receivable', v_receivable_id,
     jsonb_build_object('previous_amount_minor', v_receivable.original_amount_minor, 'amount_minor', v_amount));
  return v_receivable_id;
end;
$$;

revoke all on function public.update_receivable(jsonb) from public;
grant execute on function public.update_receivable(jsonb) to authenticated;

commit;
