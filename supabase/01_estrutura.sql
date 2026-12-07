begin;
create schema if not exists cassimiro_private;
revoke all on schema cassimiro_private from public, anon, authenticated;

create table if not exists cassimiro_private.staff (
  auth_id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  role text not null check (role in ('admin','superadmin'))
);
create table if not exists cassimiro_private.records (
  kind text not null check (kind in ('settings','students','users','attendance','payments','expenses','accounts','notices')),
  id text not null check (char_length(id) between 1 and 200),
  body jsonb not null check (jsonb_typeof(body) = 'object' and not (body ? 'password')),
  primary key (kind,id),
  check ((kind = 'settings' and id = 'main') or (kind <> 'settings' and body ? 'id' and body->>'id' = id))
);
create unique index if not exists cassimiro_portal_email on cassimiro_private.records
  (lower(body->>'accessCode')) where kind = 'users' and body->>'accessCode' like '%@%';
create unique index if not exists cassimiro_portal_code on cassimiro_private.records
  (upper(body->>'accessCode')) where kind = 'users' and (body->>'accessCode') ~ '^[A-Za-z0-9][A-Za-z0-9_-]{2,29}$';
create unique index if not exists cassimiro_regular_payment on cassimiro_private.records
  ((body->>'studentId'),(body->>'month')) where kind = 'payments' and body->>'type' = 'regular';
create unique index if not exists cassimiro_expense_recurrence on cassimiro_private.records
  ((body->>'seriesId'),(body->>'month')) where kind = 'expenses' and body ? 'seriesId';
create table if not exists cassimiro_private.audit (
  id bigint generated always as identity primary key,
  actor uuid not null,
  at timestamptz not null default now(),
  kind text not null,
  record_id text not null,
  previous jsonb,
  next jsonb
);
alter table cassimiro_private.staff enable row level security;
alter table cassimiro_private.records enable row level security;
alter table cassimiro_private.audit enable row level security;
revoke all on all tables in schema cassimiro_private from public, anon, authenticated;

create or replace function cassimiro_private.identity()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(
    (select jsonb_build_object('id',s.auth_id,'name',s.name,'role',s.role,'accessCode',upper(split_part(a.email,'@',1)))
       from cassimiro_private.staff s join auth.users a on a.id = s.auth_id
      where s.auth_id = auth.uid() and a.email_confirmed_at is not null),
    (select r.body
       from cassimiro_private.records r join auth.users a
         on lower(a.email) = lower(r.body->>'accessCode') || '@acesso.cassimiro.invalid'
         and a.raw_app_meta_data->>'cassimiro_portal_id' = r.id
      where r.kind = 'users' and coalesce(r.body->>'disabled','false') <> 'true' and a.id = auth.uid() and a.email_confirmed_at is not null
        and (r.body->>'role' = 'teacher' or (r.body->>'role' = 'student' and exists (
          select 1 from cassimiro_private.records st where st.kind = 'students'
            and st.id = r.body->>'studentId' and st.body->>'status' = 'Ativo'
        ))))
  );
$$;

create or replace function public.cassimiro_read()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me jsonb := cassimiro_private.identity();
  role_name text := me->>'role';
  mine text[] := array[]::text[];
  result jsonb;
begin
  if me is null then raise exception 'Conta sem vínculo ativo na escola.' using errcode = '42501'; end if;
  if role_name = 'teacher' then
    select coalesce(array_agg(id),array[]::text[]) into mine from cassimiro_private.records
     where kind = 'students' and body->>'teacher' = me->>'teacherName' and body->>'status' = 'Ativo';
  elsif role_name = 'student' then mine := array[me->>'studentId'];
  end if;
  select jsonb_agg(jsonb_build_object('kind',kind,'id',id,'body',
    case
      when role_name in ('admin','superadmin') then body
      when kind = 'settings' and role_name = 'student' then
        jsonb_build_object('schoolName',body->'schoolName','schoolSubtitle',body->'schoolSubtitle','pixKey',body->'pixKey')
      when kind = 'settings' then jsonb_build_object('schoolName',body->'schoolName','schoolSubtitle',body->'schoolSubtitle')
      when kind = 'students' and role_name = 'teacher' then body - array['monthlyFee','dueDay','accessCode','phone']
      when kind = 'payments' then body - 'accountId'
      else body end) order by kind,id)
  into result
  from cassimiro_private.records
  where role_name in ('admin','superadmin') or kind = 'settings'
     or (kind = 'students' and id = any(mine))
     or (kind = 'attendance' and body->>'studentId' = any(mine))
     or (role_name = 'student' and kind = 'payments' and body->>'studentId' = any(mine))
     or (kind = 'notices' and (body->>'target' = 'all' or (role_name = 'student' and body->>'target' = any(mine))));
  return jsonb_build_object('user',me,'records',coalesce(result,'[]'::jsonb));
end;
$$;

create or replace function cassimiro_private.move_balance(account_id text, delta numeric)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  before jsonb;
  after jsonb;
begin
  select body into before from cassimiro_private.records where kind='accounts' and id=account_id;
  if before is null then raise exception 'Conta vinculada não encontrada. Confira a migração do saldo.'; end if;
  after := jsonb_set(before,'{balance}',to_jsonb(round(coalesce((before->>'balance')::numeric,0)+delta,2)));
  update cassimiro_private.records set body=after where kind='accounts' and id=account_id;
  insert into cassimiro_private.audit(actor,kind,record_id,previous,next)
    values(auth.uid(),'accounts',account_id,before,after);
end;
$$;

create or replace function public.cassimiro_write(changes jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me jsonb;
  role_name text;
  ch jsonb;
  k text;
  rid text;
  old_body jsonb;
  new_body jsonb;
  expected jsonb;
  direction integer;
begin
  -- Serialize transactions while allowing independent records to merge.
  perform pg_advisory_xact_lock(815364902);
  me := cassimiro_private.identity();
  role_name := me->>'role';
  if me is null or role_name not in ('admin','teacher') then
    raise exception 'Operação sem permissão.' using errcode = '42501';
  end if;
  if changes is null or jsonb_typeof(changes) <> 'array' or jsonb_array_length(changes) > 3000 or pg_column_size(changes) > 5000000 then
    raise exception 'Lote inválido ou acima do limite.';
  end if;
  for ch in select value from jsonb_array_elements(changes) loop
    k := ch->>'kind'; rid := ch->>'id';
    new_body := nullif(ch->'next','null'::jsonb);
    expected := nullif(ch->'previous','null'::jsonb);
    if k is null or rid is null or k not in ('settings','students','users','attendance','payments','expenses','accounts','notices') then
      raise exception 'Tipo de registro inválido.';
    end if;
    select body into old_body from cassimiro_private.records where kind=k and id=rid;
    if role_name = 'teacher' then
      if k <> 'attendance' or new_body is null
        or (old_body is not null and old_body->>'studentId' is distinct from new_body->>'studentId')
        or not exists (
          select 1 from cassimiro_private.records
           where kind='students' and id=new_body->>'studentId'
             and body->>'status'='Ativo' and body->>'teacher'=me->>'teacherName'
        ) then raise exception 'Frequência fora da sua turma.' using errcode = '42501'; end if;
      if old_body is not null and (old_body->>'date' is distinct from new_body->>'date'
        or old_body->>'time' is distinct from new_body->>'time') then
        raise exception 'Use o novo horário para registrar uma reposição.' using errcode = '42501';
      end if;
    end if;
    if old_body is distinct from expected then
      raise exception 'Outro dispositivo alterou este registro. Atualize a página antes de repetir.' using errcode = '40001';
    end if;
    if new_body is not null then
      if k='users' and coalesce(new_body->>'role','') not in ('teacher','student') then
        raise exception 'Perfil inválido.';
      end if;
      if k='users' then
        if coalesce(new_body->>'accessCode','') <> '' and (
          (new_body->>'accessCode') !~ '^[A-Z0-9][A-Z0-9_-]{2,29}$'
          or (new_body->>'accessCode') in ('ADMIN','RODRIGO')) then
          raise exception 'Código inválido ou reservado.';
        end if;
        if old_body is not null and exists (
          select 1 from auth.users where raw_app_meta_data->>'cassimiro_portal_id'=rid
        ) and (old_body->>'accessCode',old_body->>'role',old_body->>'studentId') is distinct from
              (new_body->>'accessCode',new_body->>'role',new_body->>'studentId') then
          raise exception 'O código e o vínculo de um acesso ativado são permanentes.';
        end if;
      end if;
      if k='attendance' then
        if coalesce(new_body->>'date','') !~ '^\d{4}-\d{2}-\d{2}$'
          or coalesce(new_body->>'time','') !~ '^([01]\d|2[0-3]):[0-5]\d$'
          or coalesce(new_body->>'status','') not in ('Agendada','Presente','Falta','Reposição')
          or length(coalesce(new_body->>'note','')) > 4000
          or not exists(select 1 from cassimiro_private.records where kind='students' and id=new_body->>'studentId') then
          raise exception 'Frequência inválida.';
        end if;
        perform (new_body->>'date')::date;
        if (old_body is null or (old_body->>'date',old_body->>'time') is distinct from (new_body->>'date',new_body->>'time'))
          and exists(select 1 from cassimiro_private.records where kind='attendance' and id<>rid
            and body->>'studentId'=new_body->>'studentId' and body->>'date'=new_body->>'date' and body->>'time'=new_body->>'time') then
          raise exception 'Já existe uma aula para este aluno neste horário.';
        end if;
      end if;
      if k in ('payments','expenses') and (
          jsonb_typeof(new_body->'amount') is distinct from 'number' or (new_body->>'amount')::numeric < 0
          or coalesce(new_body->>'month','') !~ '^\d{4}-(0[1-9]|1[0-2])$' or new_body->>'dueDate' is null
          or coalesce(new_body->>'status','') not in ('Pago','Pendente','Atrasado')
          or (new_body->>'status'='Pago' and (new_body->>'paidAt' is null or not exists (
            select 1 from cassimiro_private.records where kind='accounts' and id=new_body->>'accountId')))) then
        raise exception 'Lançamento financeiro inválido.';
      end if;
      if k in ('payments','expenses') then
        perform (new_body->>'dueDate')::date, (new_body->>'paidAt')::date;
        if old_body->>'status'='Pago' and new_body->>'status'='Pago'
          and (old_body->>'amount',old_body->>'accountId',old_body->>'paidAt') is distinct from
              (new_body->>'amount',new_body->>'accountId',new_body->>'paidAt') then
          raise exception 'Estorne a baixa antes de alterar valor, data ou conta.';
        end if;
      end if;
      if k='accounts' and jsonb_typeof(new_body->'balance') is distinct from 'number' then
        raise exception 'Saldo inválido.';
      end if;
      if k in ('payments','expenses') then
        direction := case when k='payments' then 1 else -1 end;
        if new_body->>'status'='Pago' and old_body->>'status' is distinct from 'Pago' then
          perform cassimiro_private.move_balance(new_body->>'accountId',direction*(new_body->>'amount')::numeric);
        elsif old_body->>'status'='Pago' and new_body->>'status' is distinct from 'Pago' then
          perform cassimiro_private.move_balance(old_body->>'accountId',-direction*(old_body->>'amount')::numeric);
        end if;
      end if;
      insert into cassimiro_private.records(kind,id,body) values(k,rid,new_body)
        on conflict (kind,id) do update set body=excluded.body;
    else
      if k='users' and exists (select 1 from auth.users where raw_app_meta_data->>'cassimiro_portal_id'=rid) then
        raise exception 'Suspenda o acesso do usuário para manter o vínculo.';
      end if;
      if k='students' or (k in ('payments','expenses') and old_body->>'status'='Pago') then
        raise exception 'Preserve o histórico. Tranque o aluno ou estorne a baixa antes de excluir.';
      end if;
      if k='accounts' and exists(select 1 from cassimiro_private.records where kind in ('payments','expenses')
         and body->>'accountId'=rid) then raise exception 'Conta vinculada a lançamentos.'; end if;
      delete from cassimiro_private.records where kind=k and id=rid;
    end if;
    insert into cassimiro_private.audit(actor,kind,record_id,previous,next)
      values(auth.uid(),k,rid,old_body,new_body);
  end loop;
  return public.cassimiro_read();
end;
$$;

-- Endpoint interno para a função de administração de credenciais.
create or replace function public.cassimiro_portal_target(actor_id uuid, profile_id text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  login_code text;
  login_email text;
  account_id uuid;
begin
  if not exists(select 1 from cassimiro_private.staff s
     join auth.users a on a.id=s.auth_id
     where s.auth_id=actor_id and s.role='admin' and a.email_confirmed_at is not null) then
    raise exception 'Acesso negado.' using errcode='42501';
  end if;
  select r.body->>'accessCode' into login_code from cassimiro_private.records r
    where kind='users' and id=profile_id and body->>'role' in ('student','teacher');
  if login_code is null or login_code !~ '^[A-Z0-9][A-Z0-9_-]{2,29}$' or login_code in ('ADMIN','RODRIGO') then
    raise exception 'Cadastro sem código válido.' using errcode='42501';
  end if;
  login_email := lower(login_code) || '@acesso.cassimiro.invalid';
  select id into account_id from auth.users a
    where lower(a.email)=login_email and a.raw_app_meta_data->>'cassimiro_portal_id'=profile_id;
  return jsonb_build_object('email',login_email,'authId',account_id);
end;
$$;
revoke all on function public.cassimiro_portal_target(uuid,text) from public, anon, authenticated;
grant execute on function public.cassimiro_portal_target(uuid,text) to service_role;

revoke all on function public.cassimiro_read(), public.cassimiro_write(jsonb) from public, anon, authenticated;
grant execute on function public.cassimiro_read(), public.cassimiro_write(jsonb) to authenticated;
commit;
