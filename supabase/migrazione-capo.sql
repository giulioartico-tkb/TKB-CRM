-- TEKnote · link permanente per il capo (sola lettura)
-- Chi ha il link vede: incontri con resoconto, task da fare di tutto il team,
-- e la storia di amministratori e condomini. Non vede le schede segnate "privato",
-- i crediti, la posta né le impostazioni.
-- Il link si crea in Impostazioni (solo Administrator) e si salva nella scheda
-- config/capo con referente '__admin__': così i capicommessa non possono leggerne il codice.
-- Eseguire una volta nel SQL editor di Supabase. Si può rieseguire senza danni.

create or replace function public.capo_valido(p_token text) returns jsonb language sql stable security definer set search_path = public as $$
  select d.data from public.docs d where d.coll = 'config' and d.id = 'capo'
    and length(coalesce(p_token,'')) >= 24 and d.data ->> 'token' = p_token
    and coalesce(d.data ->> 'attivo', 'true') <> 'false' $$;

create or replace function public.vista_capo(p_token text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c jsonb; dal text;
begin
  c := public.capo_valido(p_token);
  if c is null then return null; end if;
  dal := to_char(current_date - coalesce((c ->> 'giorni')::int, 365), 'YYYY-MM-DD');
  return jsonb_build_object(
    'titolo', coalesce(nullif(c ->> 'titolo',''), 'Aggiornamenti Tekne Bio'),
    'generato', to_char(now() at time zone 'Europe/Rome', 'YYYY-MM-DD"T"HH24:MI'),
    'dal', dal,
    'incontri', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', d.id, 'referente', d.referente, 'data', d.data ->> 'data', 'ora', d.data ->> 'ora', 'tipo', d.data ->> 'tipo',
        'stato', d.data ->> 'stato', 'amministratoreId', d.data ->> 'amministratoreId', 'partner', d.data ->> 'partner',
        'luogo', d.data ->> 'luogo', 'partecipanti', d.data ->> 'partecipanti', 'sintesi', d.data ->> 'sintesi',
        'temi', d.data ->> 'temi', 'resoconto', d.data ->> 'resoconto',
        'punti', case when jsonb_typeof(d.data -> 'punti') = 'array' then d.data -> 'punti' else '[]'::jsonb end)), '[]'::jsonb)
      from public.docs d where d.coll = 'incontri' and coalesce(d.data ->> 'stato','') <> 'Annullato'
        and coalesce(d.data ->> 'privato','') <> 'true' and coalesce(d.data ->> 'data','') >= dal),
    'task', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', d.id, 'referente', d.referente, 'titolo', d.data ->> 'titolo', 'descrizione', d.data ->> 'descrizione',
        'stato', d.data ->> 'stato', 'tipologia', d.data ->> 'tipologia', 'scadenza', d.data ->> 'scadenza',
        'creata', d.data ->> 'creata', 'completata', d.data ->> 'completata', 'origine', d.data ->> 'origine',
        'condominioId', d.data ->> 'condominioId', 'amministratoreId', d.data ->> 'amministratoreId', 'incontroId', d.data ->> 'incontroId',
        'aggiornamenti', case when jsonb_typeof(d.data -> 'aggiornamenti') = 'array' then d.data -> 'aggiornamenti' else '[]'::jsonb end)), '[]'::jsonb)
      from public.docs d where d.coll = 'task' and coalesce(d.data ->> 'privato','') <> 'true'),
    'amministratori', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', d.id, 'referente', d.referente, 'ragioneSociale', d.data ->> 'ragioneSociale', 'nome', d.data ->> 'nome',
        'cognome', d.data ->> 'cognome', 'citta', d.data ->> 'citta', 'indirizzo', d.data ->> 'indirizzo',
        'eventi', case when jsonb_typeof(d.data -> 'eventi') = 'array' then d.data -> 'eventi' else '[]'::jsonb end)), '[]'::jsonb)
      from public.docs d where d.coll = 'amministratori' and coalesce(d.data ->> 'privato','') <> 'true'),
    'condomini', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', d.id, 'referente', d.referente, 'nome', d.data ->> 'nome', 'indirizzo', d.data ->> 'indirizzo', 'citta', d.data ->> 'citta',
        'stato', d.data ->> 'stato', 'amministratoreId', d.data ->> 'amministratoreId', 'primoContatto', d.data ->> 'primoContatto',
        'unita', d.data ->> 'unita',
        'impianti', case when jsonb_typeof(d.data -> 'impianti') = 'array' then d.data -> 'impianti' else '[]'::jsonb end,
        'eventi', case when jsonb_typeof(d.data -> 'eventi') = 'array' then d.data -> 'eventi' else '[]'::jsonb end)), '[]'::jsonb)
      from public.docs d where d.coll = 'condomini' and coalesce(d.data ->> 'privato','') <> 'true'),
    'offerte', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', d.id, 'condominioId', d.data ->> 'condominioId', 'numero', d.data ->> 'numero', 'servizi', d.data -> 'servizi',
        'stato', d.data ->> 'stato', 'dataInvio', d.data ->> 'dataInvio', 'creata', d.data ->> 'creata')), '[]'::jsonb)
      from public.docs d where d.coll = 'offerte' and coalesce(d.data ->> 'privato','') <> 'true')
  );
end $$;

revoke execute on function public.capo_valido(text) from public, anon, authenticated;
revoke execute on function public.vista_capo(text) from public;
grant execute on function public.vista_capo(text) to anon, authenticated;
