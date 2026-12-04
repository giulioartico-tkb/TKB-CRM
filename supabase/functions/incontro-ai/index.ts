// Edge Function "incontro-ai": trasforma il racconto di un incontro in dati strutturati per il CRM.
// La chiave API resta qui (segreto ANTHROPIC_API_KEY in Supabase), mai nel browser.
// Usa solo il token dell'utente: può chiamarla solo chi è nel team (tabella membri).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const MODELLI: Record<string, string> = {
  veloce: "claude-haiku-5-5",
  preciso: "claude-sonnet-5-5",
};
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

const TIPI_INC = ["Incontro", "Sopralluogo", "Telefonata", "Videochiamata", "Assemblea", "Incontro partner"];
const FASI = ["Prospect", "Sopralluogo", "Offerta", "In assemblea", "Cliente", "Perso"];
const SERVIZI = ["FC", "SE", "RQ", "PdC", "C+M+III", "L"];

const STRUMENTO = {
  name: "registra_incontro",
  description: "Registra nel CRM l'incontro raccontato dall'utente.",
  input_schema: {
    type: "object",
    properties: {
      data: { type: "string", description: "Data dell'incontro, AAAA-MM-GG. Se non detta: la data di oggi." },
      ora: { type: "string", description: "Ora HH:MM se detta, altrimenti stringa vuota." },
      tipo: { type: "string", enum: TIPI_INC },
      luogo: { type: "string" },
      amministratore: {
        type: "object",
        description: "Lo studio di amministrazione / gestore incontrato. Nullo se l'incontro non era con un amministratore.",
        properties: {
          id: { type: "string", description: "id dall'elenco AMMINISTRATORI se è uno di loro, altrimenti stringa vuota" },
          nome: { type: "string", description: "nome come detto o come in elenco" },
          nuovo: { type: "boolean" },
        },
        required: ["id", "nome", "nuovo"],
      },
      partner: { type: "string", description: "Manutentore/fornitore/partner incontrato (nome dall'elenco PARTNER se presente), altrimenti vuoto." },
      interlocutori: {
        type: "array",
        description: "Persone incontrate.",
        items: { type: "object", properties: { nome: { type: "string" }, ruolo: { type: "string" } }, required: ["nome", "ruolo"] },
      },
      temi: { type: "array", items: { type: "string" }, description: "Temi trattati, frasi brevi." },
      condomini: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string", description: "id dall'elenco CONDOMINI se è uno di loro, altrimenti vuoto" },
            nome: { type: "string", description: "nome breve, di solito via + civico (es. 'Firenze 17')" },
            indirizzo: { type: "string", description: "indirizzo come detto (es. 'Corso Firenze 17'); vuoto se non detto" },
            citta: { type: "string", description: "solo se diversa da Genova" },
            nuovo: { type: "boolean" },
            note: { type: "string", description: "cosa è stato detto su questo condominio" },
            fase: { type: "string", enum: [...FASI, ""], description: "nuova fase commerciale solo se cambia, altrimenti vuoto" },
            servizi: { type: "array", items: { type: "string", enum: SERVIZI }, description: "opportunità/servizi da offrire emersi" },
            impianto: {
              type: "object",
              description: "Dati dell'impianto se citati, altrimenti nullo.",
              properties: {
                tipo: { type: "string", description: "es. Centrale termica, Pompa di calore, Caldaia" },
                combustibile: { type: "string" },
                potenza: { type: "number", description: "kW" },
                manutentore: { type: "string" },
                contrattoEsistente: { type: "string", description: "chi ha il contratto attuale (es. IREN, SDP)" },
                scadenzaContratto: { type: "string", description: "AAAA-MM-GG o vuoto" },
                note: { type: "string" },
              },
            },
          },
          required: ["id", "nome", "nuovo", "note", "servizi"],
        },
      },
      task: {
        type: "array",
        description: "Una voce per ogni cosa da fare emersa (anche implicita).",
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
      prossimo_appuntamento: {
        type: "object",
        description: "Solo se è stato fissato o va fissato un nuovo incontro con data; altrimenti nullo.",
        properties: { data: { type: "string" }, ora: { type: "string" }, nota: { type: "string" } },
      },
      resoconto: { type: "string", description: "Resoconto in italiano, chiaro e sintetico, 4-12 righe, con elenchi puntati con '•'." },
      dubbi: { type: "array", items: { type: "string" }, description: "Cose incerte da verificare (nomi non riconosciuti, date ambigue)." },
    },
    required: ["data", "tipo", "temi", "condomini", "task", "resoconto"],
  },
};

const GLOSSARIO = `Tekne Bio è una ESCo di Genova che lavora con condomini, amministratori di condominio e gestori immobiliari.
Sigle: FC = fornitura combustibile; SE = servizio energia; RQ = riqualificazione (centrale termica); CT = centrale termica; PdC = pompa di calore; C+M+III = conduzione + manutenzione + terzo responsabile; L = lavori (commesse con preventivo); ACS = acqua calda sanitaria; SDP = ESCo concorrente di Genova; IREN, Europam = concorrenti/fornitori.
Fasi del condominio: Prospect → Sopralluogo → Offerta → In assemblea → Cliente (oppure Perso).`;

const REGOLE = `Regole:
- Riconosci amministratori, condomini e partner confrontando con gli elenchi forniti: la trascrizione vocale può storpiare i nomi (es. "effe ci" = FC, "Cappuro" = Capurro). Usa l'id solo se sei ragionevolmente sicuro; altrimenti lascia id vuoto, nuovo=true e segnala in "dubbi".
- I condomini sono identificati di solito da via + civico (es. "Firenze 17"). Se il condominio citato appartiene all'amministratore incontrato è più probabile che sia quello.
- Task: una per ogni azione da fare, titolo all'imperativo. Scadenze in AAAA-MM-GG calcolate da OGGI: "domani", "venerdì", "entro fine mese", "tra due settimane". Se non detta: 7 giorni lavorativi da oggi, 2 giorni se urgente.
- Urgenza: Alta se c'è una scadenza vicina, un'assemblea, un guasto, una richiesta esplicita di fretta; Bassa per cose "quando capita"; altrimenti Media.
- Complessità: Piccola (circa 1 ora: telefonata, email, sollecito), Media (circa mezza giornata: offerta, sopralluogo, conteggi), Grande (una giornata o più: progetto, diagnosi, capitolato).
- Tipologia: Gestione per fatture, letture, ripartitori, pagamenti, crediti, manutenzione, guasti, contratti in essere; altrimenti Commerciale.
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
    const auth = req.headers.get("Authorization") || "";
    let pub = req.headers.get("apikey") || Deno.env.get("SUPABASE_ANON_KEY") || "";
    if (!pub) { try { pub = Object.values(JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}"))[0] as string || ""; } catch (_) { /* niente */ } }
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, pub, { global: { headers: { Authorization: auth } } });
    const { data: u } = await sb.auth.getUser();
    if (!u?.user) return json({ errore: "non_autenticato" }, 401);
    const { data: me } = await sb.from("membri").select("nome,ruolo").eq("email", u.user.email!.toLowerCase()).maybeSingle();
    if (!me) return json({ errore: "non_nel_team" }, 403);

    const body = await req.json();
    const testo = String(body.testo || "").slice(0, 20000).trim();
    if (testo.length < 10) return json({ errore: "testo_corto", messaggio: "Racconta qualcosa di più sull'incontro." }, 400);
    const oggi = String(body.oggi || new Date().toISOString().slice(0, 10));
    const ctx = body.contesto || {};
    const elenco = (arr: unknown, f: (x: any) => string) => (Array.isArray(arr) ? arr.slice(0, 2000).map(f).join("\n") : "");
    const contesto = `AMMINISTRATORI (id | nome):\n${elenco(ctx.amministratori, (a) => `${a.id} | ${a.nome}`)}

CONDOMINI (id | nome | indirizzo | amministratore id | fase):\n${elenco(ctx.condomini, (c) => `${c.id} | ${c.nome} | ${c.indirizzo || ""} | ${c.amm || ""} | ${c.fase || ""}`)}

PARTNER (nome | tipo):\n${elenco(ctx.partner, (p) => `${p.nome} | ${p.tipo || ""}`)}`;

    const giorno = new Date(oggi + "T12:00:00").toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    const pianificato = body.pianificato ? `\nL'utente sta registrando un appuntamento già in agenda: ${JSON.stringify(body.pianificato)}. Usa questi dati se il racconto non dice altro.` : "";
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
        tool_choice: { type: "tool", name: "registra_incontro" },
        messages: [{
          role: "user",
          content: `OGGI è ${giorno} (${oggi}). Referente Tekne che racconta: ${me.nome}.${pianificato}\n\nRacconto dell'incontro (trascrizione vocale, può contenere errori):\n"""\n${testo}\n"""`,
        }],
      }),
    });
    const out = await r.json();
    if (!r.ok) return json({ errore: "api", messaggio: out?.error?.message || `Errore API ${r.status}` }, 502);
    const tool = (out.content || []).find((c: any) => c.type === "tool_use");
    if (!tool) return json({ errore: "risposta_vuota", messaggio: "L'AI non ha restituito una scheda." }, 502);
    return json({ ok: true, scheda: tool.input, modello, uso: out.usage });
  } catch (e) {
    return json({ errore: "interno", messaggio: String((e as Error)?.message || e) }, 500);
  }
});
