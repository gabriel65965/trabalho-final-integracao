-- Execute depois do 01, uma vez. Pode ser repetido sem efeito. Não apaga dados.
begin;

-- Identificador público: o ID sequencial deixa de sair da rede interna.
alter table public.produtos add column if not exists public_id uuid not null default gen_random_uuid();
create unique index if not exists produtos_public_id_unique on public.produtos(public_id);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'produtos_estoque_valido' and conrelid = 'public.produtos'::regclass) then
    alter table public.produtos add constraint produtos_estoque_valido check (estoque >= 0 and estoque_minimo >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'produtos_preco_valido' and conrelid = 'public.produtos'::regclass) then
    alter table public.produtos add constraint produtos_preco_valido check (preco >= 0);
  end if;
end;
$$;

create table if not exists public.migracoes_estoque (
  versao integer primary key,
  aplicada_em timestamptz not null default now()
);
alter table public.migracoes_estoque enable row level security;
revoke all on public.migracoes_estoque, public.produtos from anon, authenticated;
revoke all on public.migracoes_estoque from service_role;
grant select on public.migracoes_estoque to service_role;
insert into public.migracoes_estoque(versao) values (2) on conflict do nothing;

notify pgrst, 'reload schema';
commit;
