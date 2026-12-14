-- =====================================================================
-- CRM Tekne Bio · migrazione di dicembre 2026 (da eseguire UNA volta in
-- Supabase → SQL Editor → Run; si può rieseguire senza danni).
--
-- 1. Ruolo Supervisore: vede il lavoro del team in sola lettura e scrive
--    solo commenti; non vede posta, consumi AI, schede "privato" e le
--    sezioni scelte dal Gestore (config/visibilita → {"nascondi": [...]}).
-- 2. Task private: le vede e le modifica solo chi ne è referente
--    (e il Gestore, che vede tutto).
-- 3. Capi commessa: ogni Referente (e Responsabile) vede e modifica solo i
--    propri condomini, eventi e clienti (referente = lui o il suo nome in
--    data.referenti). Tutto lo vede solo il Gestore (e il Supervisore in
--    sola lettura, senza le schede nascoste). I fornitori restano comuni.
-- 4. Link condiviso degli incontri: chi ha il link (config/condivisione,
--    token di almeno 20 caratteri) vede gli incontri del referente e può
--    lasciare osservazioni, senza accedere al CRM.
-- =====================================================================

alter table public.membri drop constraint if exists membri_ruolo_check;
alter table public.membri add constraint membri_ruolo_check
  check (ruolo in ('Referente','Responsabile','Gestore','Supervisore'));

create or replace function public.mia_email() returns text language sql stable as $$
  select lower(auth.jwt() ->> 'email') $$;
create or replace function public.vede_tutto() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.mio_ruolo() in ('Gestore','Supervisore'), false) $$;
create or replace function public.puo_scrivere() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.mio_ruolo() in ('Referente','Responsabile','Gestore'), false) $$;
create or replace function public.sezioni_nascoste() returns text[] language sql stable security definer set search_path = public as $$
  select coalesce((select array(select jsonb_array_elements_text(d.data -> 'nascondi'))
                   from public.docs d where d.coll = 'config' and d.id = 'visibilita'
                   and jsonb_typeof(d.data -> 'nascondi') = 'array'), '{}'::text[]) $$;
create or replace function public.nascosto_a_me(c text, d jsonb) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.mio_ruolo() = 'Supervisore', false) and coalesce(
       c in ('posta','aiuso')
    or (d ->> 'privato') = 'true'
    or c = any(public.sezioni_nascoste()), false) $$;
-- la scheda è "mia"? (referente oppure tra i referenti di un cliente)
create or replace function public.e_mio(r text, d jsonb) returns boolean language sql stable security definer set search_path = public as $$
  select public.mio_nome() is not null and (r = public.mio_nome()
    or (jsonb_typeof(d -> 'referenti') = 'array' and (d -> 'referenti') ? public.mio_nome())) $$;
-- regola comune di accesso
create or replace function public.posso_vedere(c text, r text, d jsonb) returns boolean language sql stable security definer set search_path = public as $$
  select public.mio_ruolo() is not null and not public.nascosto_a_me(c, d) and (
    public.mio_ruolo() = 'Gestore'
    or (c = 'task' and r = public.mio_nome())
    or (c <> 'task' and (public.vede_tutto() or c = 'partner' or (r is null and c = 'config') or public.e_mio(r, d)))
  ) $$;
create or replace function public.posso_scrivere(c text, r text, d jsonb) returns boolean language sql stable security definer set search_path = public as $$
  select (c = 'commenti' and public.mio_ruolo() is not null and lower(d ->> 'autoreEmail') = public.mia_email())
    or (public.puo_scrivere() and (
      public.mio_ruolo() = 'Gestore'
      or (c = 'task' and r = public.mio_nome())
      or (c <> 'task' and (public.vede_tutto() or c in ('partner','commenti') or public.e_mio(r, d)))
    )) $$;

drop policy if exists docs_lettura on public.docs;
drop policy if exists docs_inserimento on public.docs;
drop policy if exists docs_modifica on public.docs;
drop policy if exists docs_cancellazione on public.docs;
create policy docs_lettura on public.docs for select to authenticated using (public.posso_vedere(coll, referente, data));
create policy docs_inserimento on public.docs for insert to authenticated with check (public.posso_scrivere(coll, referente, data));
create policy docs_modifica on public.docs for update to authenticated using (public.posso_scrivere(coll, referente, data)) with check (public.posso_scrivere(coll, referente, data));
create policy docs_cancellazione on public.docs for delete to authenticated using (
  (coll = 'commenti' and lower(data ->> 'autoreEmail') = public.mia_email())
  or (public.puo_scrivere() and (public.mio_ruolo() = 'Gestore'
      or (coll <> 'task' and public.vede_tutto())
      or (coll not in ('amministratori','partner','config') and referente = public.mio_nome()))));

-- ---------- link condiviso degli incontri ----------
create or replace function public.condivisione_valida(p_token text) returns jsonb language sql stable security definer set search_path = public as $$
  select d.data from public.docs d where d.coll = 'config' and d.id = 'condivisione'
    and length(coalesce(p_token,'')) >= 20 and d.data ->> 'token' = p_token
    and coalesce(d.data ->> 'attivo', 'true') <> 'false' $$;

create or replace function public.incontri_condivisi(p_token text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c jsonb; dal text; al text; res jsonb;
begin
  c := public.condivisione_valida(p_token);
  if c is null then return null; end if;
  dal := to_char(current_date - coalesce((c ->> 'giorniPassati')::int, 30), 'YYYY-MM-DD');
  al  := to_char(current_date + coalesce((c ->> 'giorniFuturi')::int, 120), 'YYYY-MM-DD');
  select coalesce(jsonb_agg(x order by x ->> 'data', x ->> 'ora'), '[]'::jsonb) into res from (
    select jsonb_build_object(
      'id', i.id, 'data', i.data ->> 'data', 'ora', i.data ->> 'ora', 'durata', i.data ->> 'durata',
      'tipo', i.data ->> 'tipo', 'stato', i.data ->> 'stato', 'luogo', i.data ->> 'luogo',
      'condomini', (select coalesce(jsonb_agg(jsonb_build_object('nome', cd.data ->> 'nome', 'indirizzo', cd.data ->> 'indirizzo', 'citta', cd.data ->> 'citta')), '[]'::jsonb)
                    from jsonb_array_elements(case when jsonb_typeof(i.data -> 'punti') = 'array' then i.data -> 'punti' else '[]'::jsonb end) p
                    join public.docs cd on cd.coll = 'condomini' and cd.id = p ->> 'condominioId' and coalesce(cd.data ->> 'privato','') <> 'true'),
      'amministratore', (select coalesce(nullif(a.data ->> 'ragioneSociale',''), trim(coalesce(a.data ->> 'nome','') || ' ' || coalesce(a.data ->> 'cognome','')))
                         from public.docs a where a.coll = 'amministratori' and a.id = i.data ->> 'amministratoreId'),
      'osservazioni', (select coalesce(jsonb_agg(jsonb_build_object('autore', k.data ->> 'autore', 'testo', k.data ->> 'testo', 'quando', k.data ->> 'quando') order by k.data ->> 'quando'), '[]'::jsonb)
                       from public.docs k where k.coll = 'commenti' and k.data ->> 'tcoll' = 'incontri' and k.data ->> 'tid' = i.id and k.data ->> 'pubblico' = 'true')
    ) x
    from public.docs i
    where i.coll = 'incontri' and i.referente = c ->> 'referente'
      and coalesce(i.data ->> 'stato','') <> 'Annullato' and coalesce(i.data ->> 'privato','') <> 'true'
      and i.data ->> 'data' between dal and al
  ) t;
  return jsonb_build_object('titolo', coalesce(c ->> 'titolo', 'Incontri'), 'referente', c ->> 'referente', 'incontri', res);
end $$;

create or replace function public.osservazione_condivisa(p_token text, p_incontro text, p_nome text, p_testo text) returns boolean language plpgsql security definer set search_path = public as $$
declare c jsonb; i record; nid text;
begin
  c := public.condivisione_valida(p_token);
  if c is null then return false; end if;
  select * into i from public.docs where coll = 'incontri' and id = p_incontro and referente = c ->> 'referente'
    and coalesce(data ->> 'privato','') <> 'true';
  if not found then return false; end if;
  if length(trim(coalesce(p_testo,''))) < 2 or length(p_testo) > 2000 or length(coalesce(p_nome,'')) > 80 then return false; end if;
  if (select count(*) from public.docs where coll = 'commenti' and data ->> 'canale' = 'link' and updated_at > now() - interval '1 hour') >= 30 then return false; end if;
  nid := 'x' || substr(md5(random()::text || clock_timestamp()::text), 1, 12);
  insert into public.docs (coll, id, referente, data) values ('commenti', nid, i.referente, jsonb_build_object(
    'id', nid, 'tcoll', 'incontri', 'tid', p_incontro,
    'titolo', coalesce(i.data ->> 'tipo','Incontro') || ' del ' || coalesce(i.data ->> 'data',''),
    'testo', trim(p_testo), 'autore', coalesce(nullif(trim(p_nome),''), 'Ospite') || ' (dal link)', 'autoreEmail', '',
    'quando', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'pubblico', true, 'canale', 'link'));
  return true;
end $$;

grant execute on function public.mia_email(), public.puo_scrivere(), public.sezioni_nascoste(), public.nascosto_a_me(text, jsonb),
  public.e_mio(text, jsonb), public.posso_vedere(text, text, jsonb), public.posso_scrivere(text, text, jsonb) to authenticated;
revoke execute on function public.condivisione_valida(text) from public, anon, authenticated;
grant execute on function public.incontri_condivisi(text), public.osservazione_condivisa(text, text, text, text) to anon, authenticated;

-- ---------- foto dei sopralluoghi (Storage, cartella privata "foto") ----------
-- percorso: incontri/<id incontro>/<file>.jpg ; le vede chi può vedere l'incontro
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('foto', 'foto', false, 8388608, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists foto_lettura on storage.objects;
drop policy if exists foto_caricamento on storage.objects;
drop policy if exists foto_cancellazione on storage.objects;
create policy foto_lettura on storage.objects for select to authenticated using (
  bucket_id = 'foto' and (public.mio_ruolo() = 'Gestore' or owner = auth.uid() or exists (
    select 1 from public.docs d where d.coll = 'incontri' and d.id = (storage.foldername(name))[2]
      and public.posso_vedere(d.coll, d.referente, d.data))));
create policy foto_caricamento on storage.objects for insert to authenticated with check (
  bucket_id = 'foto' and public.puo_scrivere() and (storage.foldername(name))[1] = 'incontri');
create policy foto_cancellazione on storage.objects for delete to authenticated using (
  bucket_id = 'foto' and (owner = auth.uid() or public.mio_ruolo() = 'Gestore'));
