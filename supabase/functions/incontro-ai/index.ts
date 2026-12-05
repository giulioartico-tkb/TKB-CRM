// Edge Function "incontro-ai" (v2): trasforma il racconto di un evento (incontro, chiamata, email, sopralluogo, intervento...)
// o un'email ricevuta in dati strutturati per il CRM, da confermare nella scheda riepilogativa.
// La chiave API resta qui (segreto ANTHROPIC_API_KEY), mai nel browser. Può chiamarla solo chi è nel team (tabella membri).
// Tetto di spesa mensile: config "ai".tetto (dollari, stima sui prezzi qui sotto); consumi registrati in docs coll "aiuso".
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const MODELLI: Record<string, string> = { veloce: "claude-haiku-5-5", preciso: "claude-sonnet-5-5" };
// prezzi indicativi in dollari per milione di token (stima per il tetto di spesa)
const PREZZI: Record<string, { in: number; out: number }> = {
  "claude-haiku-5-5": { in: 1, out: 5 },
  "claude-sonnet-5-5": { in: 3, out: 15 },
};
const TETTO_DEFAULT = 10;
const ORIGINI = ["https://tkb-crm.pages.dev", "http://localhost:8788", "https://crm.test"];

function cors(origin: string | null) {
  const ok = origin && (ORIGINI.includes(origin) || origin.endsWith(".tkb-crm.pages.dev"));
  return {
    "Access-Control-Allow-Origin": ok ? origin! : ORIGINI[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
const costo = (m: string, u: any) => {
  const p = PREZZI[m] || PREZZI["claude-sonnet-5-5"];
  return ((u?.input_tokens || 0) * p.in + (u?.cache_creation_input_tokens || 0) * p.in * 1.25 +
    (u?.cache_read_input_tokens || 0) * p.in * 0.1 + (u?.output_tokens || 0) * p.out) / 1e6;
};
const chiave = (nome: string, lista: string) => {
  const v = Deno.env.get(nome);
  if (v) return v;
  try { return Object.values(JSON.parse(Deno.env.get(lista) || "{}"))[0] as string || ""; } catch (_) { return ""; }
};

const TIPI = ["Incontro", "Sopralluogo", "Telefonata", "Videochiamata", "Email", "Messaggio", "Assemblea", "Intervento", "Offerta", "Contratto", "Incontro partner", "Nota"];
const TIPI_APP = ["Incontro", "Sopralluogo", "Videochiamata", "Assemblea", "Intervento", "Incontro partner", "Telefonata"];
const FASI = ["Prospect", "Sopralluogo", "Offerta", "In assemblea", "Cliente", "Perso"];
const SERVIZI = ["FC", "SE", "RQ", "PdC", "C+M+III", "L"];

const STRUMENTO = {
  name: "registra_evento",
  description: "Registra nel CRM l'evento raccontato dall'utente (o l'email ricevuta).",
  input_schema: {
    type: "object",
    properties: {
      rilevante: { type: "boolean", description: "Solo per le email: false se è pubblicità, newsletter, avviso automatico o non riguarda clienti/condomini/impianti." },
      data: { type: "string", description: "Data dell'evento, AAAA-MM-GG. Se non detta: oggi (per le email: la data dell'email)." },
      ora: { type: "string", description: "Ora HH:MM se detta, altrimenti vuoto." },
      tipo: { type: "string", enum: TIPI, description: "Cosa è successo. Le email ricevute sono 'Email'." },
      area: { type: "string", enum: ["Commerciale", "Gestione"], description: "Commerciale: acquisizione, offerte, trattative. Gestione: impianti già in gestione, guasti, letture, fatture, manutenzione, contratti in essere." },
      luogo: { type: "string" },
      amministratore: {
        type: "object",
        description: "Lo studio di amministrazione / gestore coinvolto. Nullo se nessuno.",
        properties: {
          id: { type: "string", description: "id dall'elenco AMMINISTRATORI se è uno di loro, altrimenti vuoto" },
          nome: { type: "string", description: "il nome come detto (anche se poi riconosciuto)" },
          nuovo: { type: "boolean" },
          certo: { type: "boolean", description: "false se il riconoscimento è incerto (nome storpiato, più candidati)" },
        },
        required: ["id", "nome", "nuovo", "certo"],
      },
      partner: { type: "string", description: "Manutentore/fornitore/partner coinvolto (nome dall'elenco PARTNER se presente), altrimenti vuoto." },
      interlocutori: { type: "array", items: { type: "object", properties: { nome: { type: "string" }, ruolo: { type: "string" } }, required: ["nome", "ruolo"] } },
      sintesi: { type: "string", description: "Una o due frasi: cosa è successo e con quale esito." },
      temi: { type: "array", items: { type: "string" }, description: "Temi trattati, frasi brevi." },
      condomini: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string", description: "id dall'elenco CONDOMINI se è uno di loro, altrimenti vuoto" },
            detto: { type: "string", description: "come è stato nominato nel racconto" },
            nome: { type: "string", description: "nome breve, di solito via + civico (es. 'Firenze 17')" },
            indirizzo: { type: "string", description: "indirizzo se detto" },
            citta: { type: "string", description: "solo se diversa da Genova" },
            nuovo: { type: "boolean" },
            certo: { type: "boolean", description: "false se il riconoscimento è incerto" },
            note: { type: "string", description: "cosa è stato detto su questo condominio" },
            fase: { type: "string", enum: [...FASI, ""], description: "nuova fase commerciale solo se cambia, altrimenti vuoto" },
            motivo: { type: "string", description: "se la fase diventa Cliente o Perso: il motivo dell'acquisizione o della perdita (es. 'prezzo migliore di SDP', 'assemblea ha scelto IREN')" },
            servizi: { type: "array", items: { type: "string", enum: SERVIZI }, description: "opportunità/servizi da offrire emersi" },
            impianto: {
              type: "object",
              description: "L'impianto di cui si parla, se si parla di un impianto. Nullo altrimenti.",
              properties: {
                id: { type: "string", description: "id dall'elenco IMPIANTI se è uno di quelli del condominio, altrimenti vuoto" },
                tipo: { type: "string", description: "es. Centrale termica, Pompa di calore, Caldaia, Fotovoltaico" },
                combustibile: { type: "string" },
                potenza: { type: "number", description: "kW" },
                manutentore: { type: "string" },
                contrattoEsistente: { type: "string", description: "chi ha il contratto attuale (es. IREN, SDP)" },
                scadenzaContratto: { type: "string", description: "AAAA-MM-GG o vuoto" },
                note: { type: "string", description: "cosa è successo all'impianto (guasto, intervento, lettura...)" },
              },
            },
          },
          required: ["id", "detto", "nome", "nuovo", "certo", "note", "servizi"],
        },
      },
      task: {
        type: "array",
        description: "Una voce per ogni cosa da fare emersa (anche implicita). Non includere gli appuntamenti già fissati con data e ora.",
        items: {
          type: "object",
          properties: {
            titolo: { type: "string", description: "imperativo, breve (es. 'Inviare offerta FC')" },
            descrizione: { type: "string" },
            condominio: { type: "string", description: "id del condominio (o nome se nuovo); vuoto se generale" },
            scadenza: { type: "string", description: "AAAA-MM-GG" },
            urgenza: { type: "string", enum: ["Alta", "Media", "Bassa"] },
            complessita: { type: "string", enum: ["Piccola", "Media", "Grande"] },
            tipologia: { type: "string", enum: ["Commerciale", "Gestione"] },
          },
          required: ["titolo", "scadenza", "urgenza", "complessita", "tipologia"],
        },
      },
      appuntamenti: {
        type: "array",
        description: "Appuntamenti/sopralluoghi/incontri fissati o da fissare con una data (anche indicativa).",
        items: {
          type: "object",
          properties: {
            data: { type: "string", description: "AAAA-MM-GG" },
            ora: { type: "string", description: "HH:MM o vuoto" },
            durata: { type: "number", description: "minuti, se detta" },
            tipo: { type: "string", enum: TIPI_APP },
            condominio: { type: "string", description: "id del condominio (o nome se nuovo); vuoto se nessuno" },
            luogo: { type: "string" },
            nota: { type: "string", description: "scopo dell'appuntamento" },
          },
          required: ["data", "tipo", "nota"],
        },
      },
      resoconto: { type: "string", description: "Resoconto in italiano, chiaro e sintetico, 3-12 righe, con elenchi puntati con '•'." },
      dubbi: { type: "array", items: { type: "string" }, description: "Cose incerte da verificare (nomi non riconosciuti, date ambigue), formulate come domanda breve." },
    },
    required: ["data", "tipo", "area", "sintesi", "temi", "condomini", "task", "appuntamenti", "resoconto"],
  },
};

const GLOSSARIO = `Tekne Bio è una ESCo di Genova che lavora con condomini, amministratori di condominio e gestori immobiliari, dalla parte commerciale (acquisizione) alla gestione degli impianti.
Sigle: FC = fornitura combustibile; SE = servizio energia; RQ = riqualificazione (centrale termica); CT = centrale termica; PdC = pompa di calore; C+M+III = conduzione + manutenzione + terzo responsabile; L = lavori (commesse con preventivo); ACS = acqua calda sanitaria; SDP = ESCo concorrente di Genova; IREN, Europam = concorrenti/fornitori.
Fasi del condominio: Prospect → Sopralluogo → Offerta → In assemblea → Cliente (oppure Perso).`;

const REGOLE = `Regole:
- Riconosci amministratori, condomini, impianti e partner confrontando con gli elenchi: la trascrizione vocale storpia i nomi (es. "effe ci" = FC, "Cappuro" = Capurro). Usa l'id solo se ragionevolmente sicuro; se incerto metti certo=false e una domanda in "dubbi" (es. "Hai detto 'Cappuro': intendevi Capurro?"). Se non c'è in elenco: id vuoto e nuovo=true.
- I condomini sono identificati di solito da via + civico (es. "Firenze 17"). Se il condominio citato appartiene all'amministratore coinvolto è più probabile che sia quello.
- Tipo: incontro di persona = Incontro; al telefono = Telefonata; email = Email; WhatsApp/SMS = Messaggio; visita tecnica = Sopralluogo; lavoro su un impianto = Intervento; invio offerta = Offerta; firma = Contratto; altro = Nota.
- Task: una per ogni azione da fare, titolo all'imperativo. Scadenze in AAAA-MM-GG calcolate da OGGI ("domani", "venerdì", "entro fine mese", "tra due settimane"). Se non detta: 7 giorni lavorativi, 2 se urgente.
- Urgenza: Alta se c'è una scadenza vicina, un'assemblea, un guasto, una richiesta esplicita di fretta; Bassa per cose "quando capita"; altrimenti Media.
- Complessità: Piccola (circa 1 ora: telefonata, email, sollecito), Media (mezza giornata: offerta, sopralluogo, conteggi), Grande (una giornata o più: progetto, diagnosi, capitolato).
- Se serve vedersi (sopralluogo, incontro, assemblea) con una data anche indicativa, mettilo in "appuntamenti" e non tra le task.
- Non inventare nulla che non sia stato detto. Il resoconto deve essere fedele e professionale.`;

Deno.serve(async (req) => {
  const h = cors(req.headers.get("origin"));
  if (req.method === "OPTIONS") return new Response("ok", { headers: h });
  const json = (o: unknown, status = 200) =>
    new Response(JSON.stringify(o), { status, headers: { ...h, "Content-Type": "application/json" } });
  try {
    const key = Deno.env.get("ANTHROPIC_API_KEY");
    if (!key) return json({ errore: "chiave_mancante", messaggio: "Manca il segreto ANTHROPIC_API_KEY nelle Edge Functions di Supabase." }, 503);

    // chi chiama deve essere un membro del team
    const url = Deno.env.get("SUPABASE_URL")!;
    const auth = req.headers.get("Authorization") || "";
    const pub = req.headers.get("apikey") || chiave("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS");
    const sb = createClient(url, pub, { global: { headers: { Authorization: auth } } });
    const { data: u } = await sb.auth.getUser();
    if (!u?.user) return json({ errore: "non_autenticato" }, 401);
    const { data: me } = await sb.from("membri").select("nome,ruolo").eq("email", u.user.email!.toLowerCase()).maybeSingle();
    if (!me) return json({ errore: "non_nel_team" }, 403);

    const body = await req.json();
    const oggi = String(body.oggi || new Date().toISOString().slice(0, 10));
    const mese = oggi.slice(0, 7);

    // tetto di spesa (con la chiave di servizio, solo lato server)
    const svc = chiave("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS");
    const adm = svc ? createClient(url, svc, { auth: { persistSession: false } }) : null;
    let tetto = TETTO_DEFAULT, speso = 0;
    if (adm) {
      const { data: cfg } = await adm.from("docs").select("data").eq("coll", "config").eq("id", "ai").maybeSingle();
      if (cfg?.data?.tetto != null && cfg.data.tetto !== "") tetto = Number(cfg.data.tetto);
      const { data: righe } = await adm.from("docs").select("data").eq("coll", "aiuso").like("id", `u${mese}%`);
      speso = (righe || []).reduce((s: number, r: any) => s + (Number(r.data?.costo) || 0), 0);
    }
    if (body.stato) return json({ ok: true, tetto, speso, mese, contabilita: !!adm });
    if (tetto > 0 && speso >= tetto) return json({ errore: "tetto", messaggio: `Raggiunto il tetto di spesa di ${tetto} $ per questo mese (speso circa ${speso.toFixed(2)} $). Si può alzare in Impostazioni.`, tetto, speso }, 402);

    const em = body.email;
    const testo = String(em ? (em.testo || "") : (body.testo || "")).slice(0, 20000).trim();
    if (!em && testo.length < 10) return json({ errore: "testo_corto", messaggio: "Racconta qualcosa di più." }, 400);

    const ctx = body.contesto || {};
    const elenco = (arr: unknown, f: (x: any) => string) => (Array.isArray(arr) ? arr.slice(0, 3000).map(f).join("\n") : "");
    const contesto = `AMMINISTRATORI (id | nome):\n${elenco(ctx.amministratori, (a) => `${a.id} | ${a.nome}`)}

CONDOMINI (id | nome | indirizzo | amministratore id | fase):\n${elenco(ctx.condomini, (c) => `${c.id} | ${c.nome} | ${c.indirizzo || ""} | ${c.amm || ""} | ${c.fase || ""}`)}

IMPIANTI (id | condominio id | descrizione):\n${elenco(ctx.impianti, (i) => `${i.id} | ${i.cond} | ${i.desc || ""}`)}

PARTNER (nome | tipo):\n${elenco(ctx.partner, (p) => `${p.nome} | ${p.tipo || ""}`)}`;

    const giorno = new Date(oggi + "T12:00:00").toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    const pianificato = body.pianificato ? `\nL'utente sta registrando un appuntamento già in agenda: ${JSON.stringify(body.pianificato)}. Usa questi dati se il racconto non dice altro.` : "";
    const domanda = em
      ? `OGGI è ${giorno} (${oggi}). Referente Tekne destinatario: ${me.nome}.\n\nEmail ricevuta da ${em.nome || ""} <${em.da || ""}> il ${em.data || ""}.\nOggetto: ${em.oggetto || ""}\nTesto:\n"""\n${testo || "(vuoto)"}\n"""\n\nRegistrala come evento di tipo Email (rilevante=false se non riguarda clienti, condomini o impianti).`
      : `OGGI è ${giorno} (${oggi}). Referente Tekne che racconta: ${me.nome}.${pianificato}\n\nRacconto (trascrizione vocale o messaggio, può contenere errori):\n"""\n${testo}\n"""`;
    const modello = MODELLI[body.modello] || MODELLI.veloce;

    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: modello,
        max_tokens: 4000,
        system: [
          { type: "text", text: `${GLOSSARIO}\n\n${REGOLE}` },
          { type: "text", text: contesto, cache_control: { type: "ephemeral" } },
        ],
        tools: [STRUMENTO],
        tool_choice: { type: "tool", name: "registra_evento" },
        messages: [{ role: "user", content: domanda }],
      }),
    });
    const out = await r.json();
    if (!r.ok) return json({ errore: "api", messaggio: out?.error?.message || `Errore API ${r.status}` }, 502);
    const c = costo(modello, out.usage);
    if (adm) {
      await adm.from("docs").upsert({
        coll: "aiuso", id: `u${mese}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, referente: me.nome,
        data: { giorno: oggi, modello, tipo: em ? "email" : "racconto", uso: out.usage, costo: c }, updated_by: u.user.email,
      });
    }
    const tool = (out.content || []).find((x: any) => x.type === "tool_use");
    if (!tool) return json({ errore: "risposta_vuota", messaggio: "L'AI non ha restituito una scheda." }, 502);
    return json({ ok: true, scheda: tool.input, modello, uso: out.usage, costo: c, speso: speso + c, tetto });
  } catch (e) {
    return json({ errore: "interno", messaggio: String((e as Error)?.message || e) }, 500);
  }
});
