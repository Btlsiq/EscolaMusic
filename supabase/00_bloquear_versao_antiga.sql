-- Efeito imediato: a versão antiga fica sem acesso à nuvem.
-- Os registros são preservados para a migração.
begin;
alter table public.school_data enable row level security;
revoke all privileges on table public.school_data from public, anon, authenticated;
drop policy if exists "Public access" on public.school_data;
commit;
