-- task · link del capo con la stessa app del team (sola lettura + commenti)
-- Chi apre capo.html#<codice> vede l'app come un supervisore: calendario, task, clienti, mappa, storia,
-- senza poter modificare nulla; può solo commentare. I commenti arrivano al referente della scheda.
-- Non vede: schede private, crediti, posta, impostazioni, consumi dell'AI.
-- Richiede migrazione-capo.sql (funzione capo_valido). Si può rieseguire senza danni.

create or replace function public.vista_capo_docs(p_token text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c jsonb;
begin
  c := public.capo_valido(p_token);
  if c is null then return null; end if;
  return jsonb_build_object(
    'titolo', coalesce(nullif(c ->> 'titolo',''), 'Aggiornamenti Tekne Bio'),
    'nome', coalesce(nullif(c ->> 'nome',''), 'Jacopo'),
    'generato', to_char(now() at time zone 'Europe/Rome', 'YYYY-MM-DD"T"HH24:MI'),
    'referenti', (select coalesce(jsonb_agg(m.nome order by m.nome), '[]'::jsonb) from public.membri m where m.ruolo <> 'Supervisore'),
    'docs', (select coalesce(jsonb_agg(jsonb_build_object('coll', d.coll, 'id', d.id, 'referente', d.referente, 'data', d.data)), '[]'::jsonb)
      from public.docs d
      where d.coll in ('amministratori','condomini','incontri','task','offerte','partner','commenti')
        and coalesce(d.data ->> 'privato','') <> 'true'));
end $$;

create or replace function public.commento_capo(p_token text, p_tcoll text, p_tid text, p_testo text, p_nome text) returns jsonb language plpgsql security definer set search_path = public as $$
declare c jsonb; o record; nid text; ref text; tit text; res jsonb;
begin
  c := public.capo_valido(p_token);
  if c is null then return null; end if;
  if p_tcoll not in ('task','incontri','condomini','amministratori','offerte') then return null; end if;
  select * into o from public.docs where coll = p_tcoll and id = p_tid and coalesce(data ->> 'privato','') <> 'true';
  if not found then return null; end if;
  if length(trim(coalesce(p_testo,''))) < 2 or length(p_testo) > 3000 or length(coalesce(p_nome,'')) > 80 then return null; end if;
  if (select count(*) from public.docs where coll = 'commenti' and data ->> 'canale' = 'capo' and updated_at > now() - interval '1 hour') >= 60 then return null; end if;
  ref := coalesce(nullif(o.referente,''), (select cd.referente from public.docs cd where cd.coll = 'condomini' and cd.id = o.data ->> 'condominioId'), '');
  tit := case p_tcoll
    when 'task' then 'Task «' || coalesce(o.data ->> 'titolo','') || '»'
    when 'incontri' then coalesce(o.data ->> 'tipo','Incontro') || ' del ' || coalesce(o.data ->> 'data','')
    when 'condomini' then coalesce(o.data ->> 'nome','Condominio')
    when 'amministratori' then coalesce(nullif(o.data ->> 'ragioneSociale',''), trim(coalesce(o.data ->> 'nome','') || ' ' || coalesce(o.data ->> 'cognome','')))
    else coalesce(o.data ->> 'numero','Offerta') end;
  nid := 'kc' || substr(md5(random()::text || clock_timestamp()::text), 1, 12);
  res := jsonb_build_object('id', nid, 'tcoll', p_tcoll, 'tid', p_tid, 'titolo', tit, 'testo', trim(p_testo),
    'autore', coalesce(nullif(trim(p_nome),''), 'Capo') || ' (link capo)', 'autoreEmail', '',
    'quando', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'canale', 'capo', 'referente', ref);
  insert into public.docs (coll, id, referente, data) values ('commenti', nid, nullif(ref,''), res);
  return res;
end $$;

revoke execute on function public.vista_capo_docs(text), public.commento_capo(text, text, text, text, text) from public;
grant execute on function public.vista_capo_docs(text), public.commento_capo(text, text, text, text, text) to anon, authenticated;

-- permessi del ruolo di servizio per le funzioni lato server (google, incontro-ai)
grant usage on schema public to service_role;
grant select, insert, update, delete on public.docs, public.membri to service_role;
do $$ begin
  if to_regclass('public.google_conn') is not null then
    grant select, insert, update, delete on public.google_conn, public.servizio_cfg, public.google_coda to service_role;
  end if;
end $$;
grant usage, select on all sequences in schema public to service_role;
