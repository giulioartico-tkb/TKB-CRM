-- task · permessi del ruolo di servizio (le funzioni lato server: google, incontro-ai)
-- Le tabelle erano state concesse solo agli utenti dell'app (authenticated): le funzioni del server
-- ricevevano "permission denied". Questo concede l'accesso solo al ruolo di servizio, che gli utenti non hanno.
-- Si può rieseguire senza danni.
grant usage on schema public to service_role;
grant select, insert, update, delete on public.docs, public.membri to service_role;
grant select, insert, update, delete on public.google_conn, public.servizio_cfg, public.google_coda to service_role;
grant usage, select on all sequences in schema public to service_role;
