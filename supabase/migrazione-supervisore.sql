-- =====================================================================
-- CRM Tekne Bio · ruolo Supervisore e elementi nascosti (05/12/2026)
-- Da eseguire UNA volta in Supabase → SQL Editor → Run (si può rieseguire).
--
-- Supervisore → vede tutto il lavoro del team in sola lettura e può
--               scrivere solo commenti (collezione "commenti").
--               Non vede: la posta, i consumi AI, le schede segnate
--               "privato" e le sezioni scelte dal Gestore
--               (config/visibilita → {"nascondi": ["offerte", ...]}).
-- Gli altri ruoli non cambiano.
-- =====================================================================

alter table public.membri drop constraint if exists membri_ruolo_check;
alter table public.membri add constraint membri_ruolo_check
  check (ruolo in ('Referente','Responsabile','Gestore','Supervisore'));

create or replace function public.mia_email() returns text language sql stable as $$
  select lower(auth.jwt() ->> 'email') $$;
create or replace function public.vede_tutto() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.mio_ruolo() in ('Responsabile','Gestore','Supervisore'), false) $$;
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

drop policy if exists docs_lettura on public.docs;
drop policy if exists docs_inserimento on public.docs;
drop policy if exists docs_modifica on public.docs;
drop policy if exists docs_cancellazione on public.docs;

create policy docs_lettura on public.docs for select to authenticated using (
  not public.nascosto_a_me(coll, data) and (
    public.vede_tutto()
    or (public.mio_ruolo() is not null and (coll in ('amministratori','partner') or referente is null or referente = public.mio_nome()))
  )
);
create policy docs_inserimento on public.docs for insert to authenticated with check (
  (coll = 'commenti' and public.mio_ruolo() is not null and lower(data ->> 'autoreEmail') = public.mia_email())
  or (public.puo_scrivere() and (public.vede_tutto() or coll in ('amministratori','partner') or referente = public.mio_nome()))
);
create policy docs_modifica on public.docs for update to authenticated using (
  (coll = 'commenti' and public.mio_ruolo() is not null and lower(data ->> 'autoreEmail') = public.mia_email())
  or (public.puo_scrivere() and (public.vede_tutto() or coll in ('amministratori','partner') or referente = public.mio_nome()))
) with check (
  (coll = 'commenti' and public.mio_ruolo() is not null and lower(data ->> 'autoreEmail') = public.mia_email())
  or (public.puo_scrivere() and (public.vede_tutto() or coll in ('amministratori','partner') or referente = public.mio_nome()))
);
create policy docs_cancellazione on public.docs for delete to authenticated using (
  (coll = 'commenti' and lower(data ->> 'autoreEmail') = public.mia_email())
  or (public.puo_scrivere() and (public.vede_tutto()
      or (coll not in ('amministratori','partner','config') and referente = public.mio_nome())))
);

grant execute on function public.mia_email(), public.puo_scrivere(), public.sezioni_nascoste(), public.nascosto_a_me(text, jsonb) to authenticated;
