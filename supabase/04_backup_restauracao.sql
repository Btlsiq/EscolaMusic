begin;
create or replace function public.cassimiro_restore_backup(backup jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  records jsonb := backup->'records';
  r jsonb;
  k text;
  rid text;
  b jsonb;
begin
  if not exists (
    select 1 from cassimiro_private.staff s join auth.users a on a.id=s.auth_id
    where s.auth_id=auth.uid() and s.role='admin' and a.email_confirmed_at is not null
  ) then raise exception 'Somente a administração pode restaurar.' using errcode='42501'; end if;
  if backup->>'format' is distinct from 'cassimiro-school-backup' or backup->>'version' is distinct from '1'
     or jsonb_typeof(records) is distinct from 'array' or octet_length(backup::text) > 5000000
     or jsonb_array_length(records) > 12000 then
    raise exception 'Arquivo de backup incompatível ou acima do limite.';
  end if;
  perform pg_advisory_xact_lock(815364902);
  if exists(select 1 from cassimiro_private.records) then
    raise exception 'A restauração só pode ser feita em um projeto vazio. Os dados atuais foram preservados.';
  end if;
  for r in select value from jsonb_array_elements(records) loop
    k := r->>'kind'; rid := r->>'id'; b := r->'body';
    if k is null or rid is null or jsonb_typeof(b) is distinct from 'object'
       or b ?| array['password','encrypted_password','password_hash','service_role','access_token','refresh_token']
       or (k <> 'settings' and b->>'id' is distinct from rid)
       or (k='settings' and rid <> 'main') then
      raise exception 'O arquivo contém um registro incompatível.';
    end if;
    case k
      when 'settings' then
        if jsonb_typeof(b->'schoolName') is distinct from 'string'
           or exists (select 1 from unnest(array['instruments','teachers','rooms']) x(field)
               where jsonb_typeof(b->x.field) is distinct from 'array'
                 or jsonb_path_exists(b->x.field, '$[*] ? (@.type() != "string")')) then
          raise exception 'Configurações incompatíveis.';
        end if;
      when 'users' then
        if coalesce(b->>'role','') not in ('student','teacher')
           or jsonb_typeof(b->'name') is distinct from 'string'
           or (coalesce(b->>'accessCode','') <> '' and
              ((b->>'accessCode') !~ '^[A-Z0-9][A-Z0-9_-]{2,29}$' or b->>'accessCode' in ('ADMIN','RODRIGO'))) then
          raise exception 'O backup contém um perfil incompatível.';
        end if;
      when 'students' then
        if jsonb_typeof(b->'name') is distinct from 'string'
           or jsonb_typeof(b->'weekdays') is distinct from 'array'
           or coalesce(b->>'status','') not in ('Ativo','Trancado')
           or coalesce(b->>'classTime','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
          raise exception 'O backup contém um cadastro de aluno incompatível.';
        end if;
      when 'accounts' then
        if jsonb_typeof(b->'balance') is distinct from 'number' then raise exception 'Saldo incompatível.'; end if;
      when 'payments','expenses' then
        if jsonb_typeof(b->'amount') is distinct from 'number'
           or coalesce(b->>'month','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
          raise exception 'Lançamento financeiro incompatível.';
        end if;
        perform (b->>'dueDate')::date, (b->>'paidAt')::date;
      when 'attendance' then
        if b->>'date' is null then raise exception 'Aula sem data.'; end if;
        perform (b->>'date')::date;
      when 'notices' then
        if b->>'title' is null or b->>'message' is null then raise exception 'Aviso incompleto.'; end if;
      else raise exception 'Tipo de registro incompatível.';
    end case;
    insert into cassimiro_private.records(kind,id,body) values(k,rid,b);
  end loop;
  insert into cassimiro_private.audit(actor,kind,record_id,next) values
    (auth.uid(),'backup','restore',jsonb_build_object('records',jsonb_array_length(records),'exportedAt',backup->>'exportedAt'));
  return public.cassimiro_read();
end;
$$;
revoke all on function public.cassimiro_restore_backup(jsonb) from public,anon,authenticated;
grant execute on function public.cassimiro_restore_backup(jsonb) to authenticated;
commit;
