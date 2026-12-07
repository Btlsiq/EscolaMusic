-- Primeiro crie estas contas confirmadas em Authentication > Users.
-- Rode o bloco ADMIN. Execute o bloco RODRIGO separadamente se quiser suporte.

do $$
declare
  account_id uuid;
begin
  select id into strict account_id from auth.users
    where lower(email)='admin@acesso.cassimiro.invalid' and email_confirmed_at is not null;
  insert into cassimiro_private.staff(auth_id,name,role)
    values(account_id,'Administração Cassimiro Music','admin')
    on conflict (auth_id) do update set name=excluded.name,role=excluded.role;
end;
$$;

/*
do $$
declare
  account_id uuid;
begin
  select id into strict account_id from auth.users
    where lower(email)='rodrigo@acesso.cassimiro.invalid' and email_confirmed_at is not null;
  insert into cassimiro_private.staff(auth_id,name,role)
    values(account_id,'Rodrigo • Bertolini Tools','superadmin')
    on conflict (auth_id) do update set name=excluded.name,role=excluded.role;
end;
$$;
*/
