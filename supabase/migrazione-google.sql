-- TEKnote · Gmail e Google Calendar collegati al gestionale lato server
-- Ogni persona collega una volta il proprio account Google (Impostazioni → Google).
-- Ogni 10 minuti la funzione Edge "google":
--   · legge le email nuove da amministratori e fornitori del CRM e prepara le proposte da confermare;
--   · invia a Google Calendar gli incontri del gestionale e porta nel gestionale gli appuntamenti
--     presi su Google con contatti del CRM (nei due sensi: spostamenti e annullamenti compresi);
--   · salva gli altri impegni Google come "occupato" per l'Agenda.
-- I token Google stanno in una tabella che nessun utente può leggere: solo la funzione lato server.
-- Eseguire una volta nel SQL editor di Supabase. Si può rieseguire senza danni.

create extension if not exists pg_cron;
create extension if not exists pg_net;

create table if not exists public.google_conn (
  email text primary key,
  google_email text,
  refresh_token text not null,
  collegato timestamptz not null default now(),
  ultima_sync timestamptz,
  esito jsonb,
  errore text,
  mail_dopo bigint
);
alter table public.google_conn enable row level security;
revoke all on public.google_conn from anon, authenticated;

create table if not exists public.servizio_cfg (k text primary key, v text not null);
alter table public.servizio_cfg enable row level security;
revoke all on public.servizio_cfg from anon, authenticated;
insert into public.servizio_cfg (k, v)
  values ('cron', replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
  on conflict (k) do nothing;

-- incontri cancellati nel gestionale: l'evento va tolto anche da Google Calendar
create table if not exists public.google_coda (id bigserial primary key, email text not null, gcal_id text not null, creato timestamptz not null default now());
alter table public.google_coda enable row level security;
revoke all on public.google_coda from anon, authenticated;

create or replace function public.google_coda_del() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.coll = 'incontri' and coalesce(old.data ->> 'gcalId', '') <> '' and coalesce(old.data ->> 'gcalOwner', '') <> '' then
    insert into public.google_coda (email, gcal_id) values (lower(old.data ->> 'gcalOwner'), old.data ->> 'gcalId');
  end if;
  return old;
end $$;
drop trigger if exists docs_google_del on public.docs;
create trigger docs_google_del after delete on public.docs for each row execute function public.google_coda_del();

-- stato del proprio collegamento (senza token)
create or replace function public.mio_google() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('collegato', true, 'google_email', google_email, 'dal', collegato, 'ultima', ultima_sync, 'esito', esito, 'errore', errore)
  from public.google_conn where email = public.mia_email() $$;
revoke execute on function public.mio_google() from public, anon;
grant execute on function public.mio_google() to authenticated;
revoke execute on function public.google_coda_del() from public, anon, authenticated;

-- sincronizzazione ogni 10 minuti
do $$ begin
  if exists (select 1 from cron.job where jobname = 'tkb-google') then perform cron.unschedule('tkb-google'); end if;
end $$;
select cron.schedule('tkb-google', '*/10 * * * *', $cron$
  select net.http_post(
    url := 'https://yndqfxpquryaumhbmode.supabase.co/functions/v1/google',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-tkb-servizio', (select v from public.servizio_cfg where k = 'cron')),
    body := '{"azione":"sync"}'::jsonb,
    timeout_milliseconds := 140000)
$cron$);

-- permessi del ruolo di servizio (la funzione google lavora con questo ruolo)
grant usage on schema public to service_role;
grant select, insert, update, delete on public.docs, public.membri, public.google_conn, public.servizio_cfg, public.google_coda to service_role;
grant usage, select on all sequences in schema public to service_role;
