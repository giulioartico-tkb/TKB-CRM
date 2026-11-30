-- =====================================================================
-- CRM Tekne Bio · schema del database (Supabase / PostgreSQL)
-- Da eseguire UNA volta in Supabase → SQL Editor → New query → Run.
-- Prima di eseguirlo, in fondo al file sostituisci l'email segnaposto
-- con l'email con cui accederai come Gestore.
-- =====================================================================

-- Chi usa il CRM: ogni persona è identificata dalla sua email di accesso.
--   Referente    → vede e modifica solo i propri condomini, incontri, task, offerte, crediti
--   Responsabile → vede e modifica tutto
--   Gestore      → come Responsabile, e in più gestisce il team
create table if not exists public.membri (
  email  text primary key,
  nome   text not null unique,
  ruolo  text not null default 'Referente' check (ruolo in ('Referente','Responsabile','Gestore'))
);

-- Tutti i dati del CRM. "coll" è il tipo di scheda
-- (amministratori, condomini, incontri, task, offerte, crediti, partner, config),
-- "data" contiene la scheda completa, "referente" serve ai permessi.
create table if not exists public.docs (
  coll        text not null,
  id          text not null,
  referente   text,
  data        jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  text default (auth.jwt() ->> 'email'),
  primary key (coll, id)
);
create index if not exists docs_coll_ref on public.docs (coll, referente);

create or replace function public.touch_docs() returns trigger language plpgsql as $$
begin new.updated_at := now(); new.updated_by := auth.jwt() ->> 'email'; return new; end $$;
drop trigger if exists docs_touch on public.docs;
create trigger docs_touch before insert or update on public.docs for each row execute function public.touch_docs();

-- Funzioni di supporto per i permessi (security definer: leggono "membri" senza ricorsione)
create or replace function public.mio_ruolo() returns text language sql stable security definer set search_path = public as $$
  select ruolo from public.membri where lower(email) = lower(auth.jwt() ->> 'email') $$;
create or replace function public.mio_nome() returns text language sql stable security definer set search_path = public as $$
  select nome from public.membri where lower(email) = lower(auth.jwt() ->> 'email') $$;
create or replace function public.vede_tutto() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.mio_ruolo() in ('Responsabile','Gestore'), false) $$;

alter table public.membri enable row level security;
alter table public.docs   enable row level security;

drop policy if exists membri_lettura on public.membri;
drop policy if exists membri_scrittura on public.membri;
create policy membri_lettura   on public.membri for select to authenticated using (public.mio_ruolo() is not null);
create policy membri_scrittura on public.membri for all    to authenticated using (public.mio_ruolo() = 'Gestore') with check (public.mio_ruolo() = 'Gestore');

-- Anagrafiche condivise (amministratori, partner) e impostazioni senza referente: tutti i membri le leggono.
-- Il resto: ogni referente vede le schede con il proprio nome; Responsabili e Gestore vedono tutto.
drop policy if exists docs_lettura on public.docs;
drop policy if exists docs_inserimento on public.docs;
drop policy if exists docs_modifica on public.docs;
drop policy if exists docs_cancellazione on public.docs;
create policy docs_lettura on public.docs for select to authenticated using (
  public.vede_tutto()
  or (public.mio_ruolo() is not null and (coll in ('amministratori','partner') or referente is null or referente = public.mio_nome()))
);
create policy docs_inserimento on public.docs for insert to authenticated with check (
  public.vede_tutto()
  or (public.mio_ruolo() is not null and (coll in ('amministratori','partner') or referente = public.mio_nome()))
);
create policy docs_modifica on public.docs for update to authenticated using (
  public.vede_tutto()
  or (public.mio_ruolo() is not null and (coll in ('amministratori','partner') or referente = public.mio_nome()))
) with check (
  public.vede_tutto()
  or (public.mio_ruolo() is not null and (coll in ('amministratori','partner') or referente = public.mio_nome()))
);
create policy docs_cancellazione on public.docs for delete to authenticated using (
  public.vede_tutto()
  or (public.mio_ruolo() is not null and coll not in ('amministratori','partner','config') and referente = public.mio_nome())
);

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.docs, public.membri to authenticated;
grant execute on function public.mio_ruolo(), public.mio_nome(), public.vede_tutto() to authenticated;
revoke all on public.docs, public.membri from anon;

-- Aggiornamenti in tempo reale tra colleghi
do $$ begin
  alter publication supabase_realtime add table public.docs;
exception when duplicate_object then null; when undefined_object then null; end $$;

-- ---------------------------------------------------------------------
-- Team iniziale. SOSTITUISCI l'email del Gestore prima di eseguire.
-- Gli altri referenti puoi aggiungerli dopo dall'app (Team e impostazioni),
-- inserendo l'email con cui accederanno.
-- ---------------------------------------------------------------------
insert into public.membri (email, nome, ruolo) values
  ('giulio.artico@teknesco.it', 'Artico', 'Gestore')
on conflict (email) do update set nome = excluded.nome, ruolo = excluded.ruolo;
