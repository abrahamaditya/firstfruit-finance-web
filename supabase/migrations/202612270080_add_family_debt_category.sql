-- Utang keluarga yang dibayarkan dihitung sebagai pemberian, jadi kategorinya berada di
-- Giving › Sowing. Debt & Bills di bawah Needs tetap untuk utang lain dan biaya kartu.
-- Hanya menambah satu kategori; transaksi yang sudah ada tidak disentuh.
do $$
declare
  v_sowing record;
begin
  for v_sowing in
    select sowing.id, sowing.workspace_id
    from public.categories sowing
    join public.categories giving on giving.id = sowing.parent_id
    where sowing.flow = 'expense'
      and sowing.normalized_name = 'sowing'
      and sowing.archived_at is null
      and giving.normalized_name = 'giving'
      and giving.parent_id is null
      and giving.archived_at is null
      and sowing.workspace_id is not null
  loop
    if not exists (
      select 1
      from public.categories
      where workspace_id = v_sowing.workspace_id
        and flow = 'expense'
        and parent_id = v_sowing.id
        and normalized_name = 'family debt'
        and archived_at is null
    ) then
      insert into public.categories (
        workspace_id, flow, parent_id, depth, name, sort_order, is_system
      ) values (
        v_sowing.workspace_id, 'expense', v_sowing.id, 3, 'Family Debt', 15, false
      );
    end if;
  end loop;
end;
$$;
