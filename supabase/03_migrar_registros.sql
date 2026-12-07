-- Execute após restringir a versão antiga. Importe apenas se os dados legados
-- forem reais e tiverem sido conferidos com um backup confiável.
begin;
do $$
declare
  source jsonb;
  collection text;
  item jsonb;
begin
  perform pg_advisory_xact_lock(815364902);
  if exists(select 1 from cassimiro_private.records) then
    raise exception 'A versão nova já tem registros. Migração interrompida para evitar sobreposição.';
  end if;
  select payload into strict source from public.school_data where id='main';
  insert into cassimiro_private.records(kind,id,body)
    values('settings','main',(source->'settings') - array['password','allowPublicSignup','currentMonth']);
  foreach collection in array array['students','users','attendance','payments','expenses','accounts','notices'] loop
    for item in select value from jsonb_array_elements(coalesce(source->collection,'[]'::jsonb)) loop
      if collection='users' then
        if coalesce(item->>'role','') not in ('teacher','student') then continue; end if;
        item := jsonb_set(item - 'password','{accessCode}',to_jsonb(
          case when upper(coalesce(item->>'accessCode','')) ~ '^[A-Z0-9][A-Z0-9_-]{2,29}$'
                 and upper(item->>'accessCode') not in ('ADMIN','RODRIGO')
               then upper(item->>'accessCode') else '' end));

      else item := item - 'password';
      end if;
      insert into cassimiro_private.records(kind,id,body) values(collection,item->>'id',item);
    end loop;
  end loop;
end;
$$;
commit;
