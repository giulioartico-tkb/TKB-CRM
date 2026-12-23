// Edge Function "incontro-ai" (v3): trasforma il racconto di un evento (incontro, chiamata, email, sopralluogo, intervento...)
// o un'email ricevuta in dati strutturati per il CRM, da confermare nella scheda riepilogativa.
// Due motori possibili (v3): NVIDIA Nemotron 3.5 Lightning (API gratuita di prova, segreto NVIDIA_API_KEY, compatibile OpenAI)
// e Anthropic Claude (a consumo, segreto ANTHROPIC_API_KEY). Si sceglie in config "ai".motore ("nvidia" | "anthropic");
// senza scelta si usa NVIDIA se la sua chiave c'è. Le chiavi restano qui, mai nel browser. Solo chi è nel team può chiamarla.
// Tetto di spesa mensile (solo Anthropic): config "ai".tetto; consumi registrati in docs coll "aiuso".
// v4: "storia" (il dossier del cliente costruito dall'app con i dati del CRM) come contesto del racconto;
//     "registrazione" (trascrizione di un incontro registrato: testi lunghi, più persone che parlano);
//     "briefing" (riassunto di preparazione prima di un incontro, solo dai dati del CRM).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const MODELLI: Record<string, string> = { veloce: "claude-haiku-5-5", preciso: "claude-sonnet-5-5" };
// prezzi indicativi in dollari per milione di token (stima per il tetto di spesa)
const PREZZI: Record<string, { in: number; out: number }> = {
  "claude-haiku-5-5": { in: 1, out: 5 },
  "claude-sonnet-5-5": { in: 3, out: 15 },
};
const TETTO_DEFAULT = 10;
const NV_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const NV_MODELLO = "nvidia/nemotron-3.5-lightning-30b-a3b";

// Estrae l'oggetto JSON della scheda da una risposta OpenAI-compatibile (tool call o testo).
function schedaDaOpenAI(out: any, nome = "registra_evento"): any {
  const msg = out?.choices?.[0]?.message || {};
  const tc = (msg.tool_calls || []).find((t: any) => t?.function?.name === nome) || (msg.tool_calls || [])[0];
  const prova = (t: string) => {
    if (!t) return null;
    t = String(t).replace(/<think>[\s\S]*?<\/think>/g, "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
    try { return JSON.parse(t); } catch { /* cerca il primo oggetto completo */ }
    const i = t.indexOf("{"), j = t.lastIndexOf("}");
    if (i >= 0 && j > i) { try { return JSON.parse(t.slice(i, j + 1)); } catch { return null; } }
    return null;
  };
  let o = tc ? (typeof tc.function.arguments === "string" ? prova(tc.function.arguments) : tc.function.arguments) : null;
  if (!o) o = prova(msg.content || "");
  if (o && o[nome] && typeof o[nome] === "object") o = o[nome];
  if (o && o.arguments && typeof o.arguments === "object" && !o.tipo && !o.titoli) o = o.arguments;
  return o && typeof o === "object" ? o : null;
}

async function chiamaNvidia(key: string, sistema: string, domanda: string, ragiona: boolean, strumento: any = STRUMENTO) {
  const base: any = {
    model: NV_MODELLO,
    messages: [{ role: "system", content: sistema }, { role: "user", content: domanda }],
    tools: [{ type: "function", function: { name: strumento.name, description: strumento.description, parameters: strumento.input_schema } }],
    temperature: 0.3, top_p: 0.95, max_tokens: ragiona ? 12000 : 6000,
    chat_template_kwargs: { enable_thinking: ragiona },
  };
  // prima chiede la funzione in modo esplicito; se il servizio non lo accetta riprova in modo più permissivo
  const scelte: any[] = [{ type: "function", function: { name: strumento.name } }, "required", "auto"];
  let ultimo: any = null;
  for (const tool_choice of scelte) {
    const r = await fetch(NV_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ ...base, tool_choice }),
    });
    const testo = await r.text();
    let out: any = null;
    try { out = JSON.parse(testo); } catch { out = { error: { message: testo.slice(0, 300) } }; }
    if (r.status === 429) return { errore: "limite", messaggio: "Troppe richieste al servizio gratuito NVIDIA (circa 40 al minuto): riprova tra un minuto.", status: 429 };
    if (r.status === 401 || r.status === 403) return { errore: "chiave", messaggio: "La chiave NVIDIA non è valida o è scaduta: generane una nuova su build.nvidia.com.", status: 502 };
    if (!r.ok) { ultimo = out; if (r.status === 400 || r.status === 422) continue; return { errore: "api", messaggio: out?.error?.message || out?.detail || `Errore NVIDIA ${r.status}`, status: 502 }; }
    const scheda = schedaDaOpenAI(out, strumento.name);
    if (scheda) return { scheda, uso: out.usage || null };
    ultimo = { error: { message: "risposta senza scheda" } };
  }
  return { errore: "risposta_vuota", messaggio: "Il modello NVIDIA non ha restituito una scheda valida: riprova, o scegli Claude in Impostazioni. " + (ultimo?.error?.message || ""), status: 502 };
}
// risposta in testo libero (briefing), senza funzioni
async function testoNvidia(key: string, sistema: string, domanda: string) {
  const r = await fetch(NV_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ model: NV_MODELLO, messages: [{ role: "system", content: sistema }, { role: "user", content: domanda }], temperature: 0.3, top_p: 0.95, max_tokens: 4000, chat_template_kwargs: { enable_thinking: false } }),
  });
  const t = await r.text();
  let out: any = null;
  try { out = JSON.parse(t); } catch { out = { error: { message: t.slice(0, 300) } }; }
  if (r.status === 429) return { errore: "limite", messaggio: "Troppe richieste al servizio gratuito NVIDIA: riprova tra un minuto.", status: 429 };
  if (!r.ok) return { errore: "api", messaggio: out?.error?.message || out?.detail || `Errore NVIDIA ${r.status}`, status: 502 };
  const testo = String(out?.choices?.[0]?.message?.content || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  return testo ? { testo, uso: out.usage || null } : { errore: "risposta_vuota", messaggio: "Il modello NVIDIA non ha risposto.", status: 502 };
}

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

// client "di servizio": funziona sia con la vecchia chiave service_role (JWT) sia con le nuove chiavi sb_secret_…,
// che vanno mandate solo nell'intestazione apikey (non come Bearer)
const isJwt = (k: string) => k.split(".").length === 3;
function clientServizio(url: string, key: string) {
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input: any, init: any = {}) => {
        const h = new Headers(init.headers || {});
        if (!isJwt(key)) { h.set("apikey", key); if (h.get("Authorization") === `Bearer ${key}`) h.delete("Authorization"); }
        return fetch(input, { ...init, headers: h });
      },
    },
  });
}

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
            titolo: { type: "string", description: "chiaro da solo, ritrovabile in un elenco: azione + oggetto (servizio, documento) + condominio o amministratore (es. 'Inviare l'offerta FC per Isola del Vescovo 191', 'Followup dell'offerta RQ+SE per Napoli 66-66A-72')" },
            descrizione: { type: "string" },
            condominio: { type: "string", description: "id del condominio (o nome se nuovo); vuoto se generale" },
            scadenza: { type: "string", description: "Lascia vuoto: le scadenze per ora non si gestiscono." },
            urgenza: { type: "string", enum: ["Alta", "Media", "Bassa"] },
            complessita: { type: "string", enum: ["Piccola", "Media", "Grande"] },
            tipologia: { type: "string", enum: ["Commerciale", "Gestione"] },
          },
          required: ["titolo", "urgenza", "complessita", "tipologia"],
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

const STRUMENTO_TITOLI = {
  name: "titoli_task",
  description: "Restituisce i titoli riscritti delle task, nello stesso ordine.",
  input_schema: {
    type: "object",
    properties: {
      titoli: {
        type: "array",
        items: { type: "object", properties: { i: { type: "number", description: "indice della task ricevuta" }, titolo: { type: "string" } }, required: ["i", "titolo"] },
      },
    },
    required: ["titoli"],
  },
};
const REGOLE_TITOLI = `Riscrivi il titolo di ogni task perché sia chiaro letto da solo in un elenco e facile da ritrovare.
- Forma: azione + oggetto (servizio con la sigla, documento, pagamento, impianto) + "per" + condominio (scritto esattamente come nel campo condominio). Se non c'è un condominio: "con" + amministratore. Esempio: titolo "Followup", condominio "Isola del Vescovo 191", contesto offerta FC → "Followup dell'offerta FC per Isola del Vescovo 191".
- Usa solo quello che c'è nel titolo, nella descrizione e nel contesto (incontro, offerte aperte, note): non inventare servizi, importi o persone. Se il contesto non dice di cosa è il followup, scrivi "Followup per <condominio>".
- Mantieni le sigle (FC, SE, RQ, CT, PdC, ACS, C+M+III) e i nomi di persone/aziende presenti.
- Italiano, maiuscola iniziale, niente punto finale, massimo 90 caratteri.
- Se il titolo è già chiaro e contiene il condominio o l'amministratore, restituiscilo uguale (al massimo con i nomi corretti).`;

const GLOSSARIO = `Tekne Bio è una ESCo di Genova che lavora con condomini, amministratori di condominio e gestori immobiliari, dalla parte commerciale (acquisizione) alla gestione degli impianti.
Sigle: FC = fornitura combustibile; SE = servizio energia; RQ = riqualificazione (centrale termica); CT = centrale termica; PdC = pompa di calore; C+M+III = conduzione + manutenzione + terzo responsabile; L = lavori (commesse con preventivo); ACS = acqua calda sanitaria; SDP = ESCo concorrente di Genova; IREN, Europam = concorrenti/fornitori.
Fasi del condominio: Prospect → Sopralluogo → Offerta → In assemblea → Cliente (oppure Perso).`;

const REGOLE = `Regole:
- Riconosci amministratori, condomini, impianti e partner confrontando con gli elenchi: la trascrizione vocale storpia i nomi (es. "effe ci" = FC, "Cappuro" = Capurro). Usa l'id solo se ragionevolmente sicuro; se incerto metti certo=false e una domanda in "dubbi" (es. "Hai detto 'Cappuro': intendevi Capurro?"). Se non c'è in elenco: id vuoto e nuovo=true.
- I condomini sono identificati di solito da via + civico (es. "Firenze 17"). Se il condominio citato appartiene all'amministratore coinvolto è più probabile che sia quello.
- Tipo: incontro di persona = Incontro; al telefono = Telefonata; email = Email; WhatsApp/SMS = Messaggio; visita tecnica = Sopralluogo; lavoro su un impianto = Intervento; invio offerta = Offerta; firma = Contratto; altro = Nota.
- Task: una per ogni azione da fare. Il titolo deve essere chiaro anche letto da solo in un elenco: azione + oggetto (servizio con la sigla, documento, pagamento) + "per" + nome del condominio come scritto nell'elenco (o "con" + amministratore se non c'è un condominio). Mai titoli generici come "Followup", "Sentire", "Offerta": scrivi "Followup dell'offerta FC per Isola del Vescovo 191". Massimo 90 caratteri. Scadenza: lasciala vuota.
- Urgenza: Alta se c'è una scadenza vicina, un'assemblea, un guasto, una richiesta esplicita di fretta; Bassa per cose "quando capita"; altrimenti Media.
- Complessità: Piccola (circa 1 ora: telefonata, email, sollecito), Media (mezza giornata: offerta, sopralluogo, conteggi), Grande (una giornata o più: progetto, diagnosi, capitolato).
- Se serve vedersi (sopralluogo, incontro, assemblea) con una data anche indicativa, mettilo in "appuntamenti" e non tra le task.
- Amministratore: è quello del condominio citato (colonna "amministratore id" dell'elenco CONDOMINI), salvo che il racconto ne nomini esplicitamente un altro. Il cognome di una persona citata (es. "Vargiu") può essere la persona dello studio, non il nome dello studio.
- Fase: compilala solo se il racconto dice un cambio di fase (es. "hanno firmato" = Cliente, "hanno scelto un altro" = Perso). Mai una fase precedente a quella attuale; per un condominio già Cliente lasciala vuota salvo che sia perso.
- Impianto: compilalo solo se il racconto parla dell'impianto (caldaia, centrale, pompa di calore, potenza, combustibile, manutentore, contratto). Se il condominio ha già un impianto nell'elenco IMPIANTI usa il suo id. Non inventare tipo o combustibile.
- Appuntamenti: solo incontri FUTURI da fissare. Mai l'evento che si sta raccontando (se il racconto è un sopralluogo fatto oggi, non rimetterlo negli appuntamenti).
- Task: solo le azioni dette o promesse nel racconto; non aggiungere passi successivi che nessuno ha nominato.
- Interlocutori: solo le persone esterne (amministratore, consiglieri, tecnici), mai il referente Tekne.
- Sintesi: una frase breve all'indicativo, senza ripetere "referente Tekne" (es. "Vargiu chiede l'offerta di rinnovo del servizio energia per Elsa 16").
- Nomi: in sintesi, temi, resoconto, note, task e appuntamenti scrivi amministratori, condomini e partner come sono scritti negli elenchi (es. se è stato detto "Banti" e corrisponde a Libanti, scrivi Libanti), mai la forma storpiata della trascrizione.
- Non inventare nulla che non sia stato detto. Il resoconto deve essere fedele e professionale.
- STORIA DEL CLIENTE (se presente): serve solo a capire nomi, impianti e riferimenti ("l'offerta di cui parlavamo", "il guasto della settimana scorsa"). Non riportare nel resoconto cose che non sono state dette ora.
- Task già aperte nella STORIA: non ricrearle. Se il racconto dice che una è stata fatta o è superata, scrivilo in "dubbi" (es. "Segnare come completata: Inviare l'offerta FC per Firenze 17?").
- REGISTRAZIONE (se il testo è la trascrizione di un incontro registrato): parlano più persone, indicate come "Persona A", "Persona B"... Capisci dal contesto chi è il referente Tekne e chi l'amministratore o i condomini; negli interlocutori metti i nomi solo se vengono detti. Ricava decisioni, richieste, numeri e impegni presi da ciascuno; ignora saluti e chiacchiere. Il resoconto può essere più lungo (fino a 25 righe) e diviso per argomenti.`;

const REGOLE_BRIEFING = `Prepari il BRIEFING che il referente Tekne legge sul telefono prima di un incontro. Usa SOLO l'incontro e la STORIA forniti: non inventare nulla; se un dato manca scrivi "non risulta".
Struttura, con questi titoli in maiuscolo e sotto elenchi puntati con "•":
CHI INCONTRI: studio o amministratore, persone già sentite, condomini coinvolti con la fase.
A CHE PUNTO SIAMO: 2-4 righe sulla situazione commerciale e di gestione.
ULTIMI CONTATTI: i 3-6 fatti più utili, con la data (gg/mm/aaaa).
IMPEGNI APERTI: task aperte (segnala le scadute) e offerte in sospeso, con chi deve fare cosa.
IMPIANTI E CONTRATTI: solo i dati utili all'incontro (tipo, potenza, combustibile, manutentore, contratti e scadenze).
DA TOCCARE NELL'INCONTRO: 3-6 punti o domande concrete che derivano dalla storia.
Al massimo 35 righe, frasi brevi, italiano. Scrivi i nomi esattamente come nella storia.`;

Deno.serve(async (req) => {
  const h = cors(req.headers.get("origin"));
  if (req.method === "OPTIONS") return new Response("ok", { headers: h });
  const json = (o: unknown, status = 200) =>
    new Response(JSON.stringify(o), { status, headers: { ...h, "Content-Type": "application/json" } });
  try {
    const key = Deno.env.get("ANTHROPIC_API_KEY");
    const nvKey = Deno.env.get("NVIDIA_API_KEY");
    if (!key && !nvKey) return json({ errore: "chiave_mancante", messaggio: "Manca la chiave dell'AI: aggiungi il segreto NVIDIA_API_KEY (gratuito) o ANTHROPIC_API_KEY nelle Edge Functions di Supabase." }, 503);

    // chi chiama deve essere un membro del team
    const url = Deno.env.get("SUPABASE_URL")!;
    const svc = chiave("SUPABASE_SECRET_KEYS_X", "SUPABASE_SECRET_KEYS") || chiave("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS");
    const adm = svc ? clientServizio(url, svc) : null;
    let me: any = null, u: any = null;
    const servizio = req.headers.get("x-tkb-servizio");
    if (servizio) {
      // chiamata dalla funzione "google" (lettura della posta lato server) per conto di un membro del team
      if (!adm) return json({ errore: "non_autorizzato" }, 403);
      const { data: c } = await adm.from("servizio_cfg").select("v").eq("k", "cron").maybeSingle();
      if (!c?.v || c.v !== servizio) return json({ errore: "non_autorizzato" }, 403);
      const em = String(req.headers.get("x-tkb-utente") || "").toLowerCase();
      ({ data: me } = await adm.from("membri").select("nome,ruolo").eq("email", em).maybeSingle());
      if (!me) return json({ errore: "non_nel_team" }, 403);
      u = { user: { email: em } };
    } else {
      const auth = req.headers.get("Authorization") || "";
      const pub = req.headers.get("apikey") || chiave("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS");
      const sb = createClient(url, pub, { global: { headers: { Authorization: auth } } });
      ({ data: u } = await sb.auth.getUser());
      if (!u?.user) return json({ errore: "non_autenticato" }, 401);
      ({ data: me } = await sb.from("membri").select("nome,ruolo").eq("email", u.user.email!.toLowerCase()).maybeSingle());
      if (!me) return json({ errore: "non_nel_team" }, 403);
    }

    const body = await req.json();
    const oggi = String(body.oggi || new Date().toISOString().slice(0, 10));
    const mese = oggi.slice(0, 7);

    // tetto di spesa (con la chiave di servizio, solo lato server)
    let tetto = TETTO_DEFAULT, speso = 0, scelto = "";
    if (adm) {
      const { data: cfg } = await adm.from("docs").select("data").eq("coll", "config").eq("id", "ai").maybeSingle();
      if (cfg?.data?.tetto != null && cfg.data.tetto !== "") tetto = Number(cfg.data.tetto);
      scelto = String(cfg?.data?.motore || "");
      const { data: righe } = await adm.from("docs").select("data").eq("coll", "aiuso").like("id", `u${mese}%`);
      speso = (righe || []).reduce((s: number, r: any) => s + (Number(r.data?.costo) || 0), 0);
    }
    const motore = scelto === "anthropic" && key ? "anthropic" : scelto === "nvidia" && nvKey ? "nvidia" : nvKey ? "nvidia" : "anthropic";
    const disponibili = { nvidia: !!nvKey, anthropic: !!key };
    if (body.stato) return json({ ok: true, tetto, speso, mese, contabilita: !!adm, motore, disponibili, scelto });
    if (motore === "anthropic" && tetto > 0 && speso >= tetto) return json({ errore: "tetto", messaggio: `Raggiunto il tetto di spesa di ${tetto} $ per questo mese (speso circa ${speso.toFixed(2)} $). Si può alzare in Impostazioni.`, tetto, speso }, 402);

    // foto di una pagina di appunti: trascrizione con Claude (lettura delle immagini)
    if (Array.isArray(body.immagini) && body.immagini.length) {
      if (!key) return json({ errore: "serve_claude", messaggio: "Per leggere le foto degli appunti serve la chiave di Claude (segreto ANTHROPIC_API_KEY)." }, 503);
      if (tetto > 0 && speso >= tetto) return json({ errore: "tetto", messaggio: `Raggiunto il tetto di spesa di ${tetto} $ per questo mese. Si può alzare in Impostazioni.`, tetto, speso }, 402);
      const imgs = body.immagini.slice(0, 4).filter((x: any) => x && /^image\/(jpeg|png|webp)$/.test(String(x.mime)) && typeof x.dati === "string" && x.dati.length < 6_000_000);
      if (!imgs.length) return json({ errore: "immagine", messaggio: "Foto non valida: usa JPEG o PNG." }, 400);
      const ctxF = body.contesto || {};
      const nomi = [
        ...(Array.isArray(ctxF.amministratori) ? ctxF.amministratori.slice(0, 1500).map((a: any) => a.nome) : []),
        ...(Array.isArray(ctxF.condomini) ? ctxF.condomini.slice(0, 1500).map((c: any) => c.nome) : []),
        ...(Array.isArray(ctxF.partner) ? ctxF.partner.slice(0, 300).map((p: any) => p.nome) : []),
      ].filter(Boolean).join("; ");
      const giornoF = new Date(oggi + "T12:00:00").toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
      const istr = `OGGI è ${giornoF}. Le immagini sono foto di una o più pagine di appunti scritti a mano (o stampati) da ${me.nome} di Tekne Bio, presi durante o dopo un incontro, una telefonata o un sopralluogo.
Ricostruisci l'incontro come racconto in prima persona di ${me.nome}, fedele agli appunti, in italiano, in prosa semplice (puoi usare elenchi per le cose da fare).
- Riporta tutto quello che c'è: persone, condomini (via e civico), impianti, cifre, date, scadenze, decisioni, cose da fare, appuntamenti.
- Scrivi per esteso le abbreviazioni ovvie (amm. = amministratore, cond. = condominio, CT = centrale termica, FC, SE, RQ, C+M+III restano sigle).
- Correggi i nomi solo se sei sicuro guardando questi nomi noti: ${nomi.slice(0, 12000)}
- Dove una parola non si legge scrivi [illeggibile]. Non inventare nulla e non aggiungere commenti tuoi.
- Se gli appunti hanno una data, mettila all'inizio ("Il 10 dicembre ...").
Rispondi solo con il racconto.`;
      const modelloF = MODELLI.preciso;
      const rf = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({
          model: modelloF, max_tokens: 3000,
          messages: [{ role: "user", content: [...imgs.map((i: any) => ({ type: "image", source: { type: "base64", media_type: i.mime, data: i.dati } })), { type: "text", text: istr }] }],
        }),
      });
      const of = await rf.json();
      if (!rf.ok) return json({ errore: "api", messaggio: of?.error?.message || `Errore API ${rf.status}` }, 502);
      const cf = costo(modelloF, of.usage);
      if (adm) {
        await adm.from("docs").upsert({
          coll: "aiuso", id: `u${mese}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, referente: me.nome,
          data: { giorno: oggi, modello: modelloF, motore: "anthropic", tipo: "foto", uso: of.usage, costo: cf }, updated_by: u.user.email,
        });
      }
      const testoF = (of.content || []).filter((x: any) => x.type === "text").map((x: any) => x.text).join("\n").trim();
      if (!testoF) return json({ errore: "risposta_vuota", messaggio: "Non sono riuscito a leggere gli appunti." }, 502);
      return json({ ok: true, testo: testoF, modello: modelloF, costo: cf, speso: speso + cf, tetto });
    }

    // titoli delle task resi chiari (Nemotron se c'è la chiave, altrimenti Claude Haiku)
    if (Array.isArray(body.titoli)) {
      const lista = body.titoli.slice(0, 40).map((t: any, i: number) => ({
        i, titolo: String(t?.titolo || "").slice(0, 200), descrizione: String(t?.descrizione || "").slice(0, 400),
        condominio: String(t?.condominio || "").slice(0, 120), amministratore: String(t?.amministratore || "").slice(0, 120),
        origine: String(t?.origine || "").slice(0, 40), contesto: String(t?.contesto || "").slice(0, 700),
      })).filter((t: any) => t.titolo);
      if (!lista.length) return json({ ok: true, titoli: [] });
      const domandaT = `Task da riscrivere (JSON):\n${JSON.stringify(lista)}\n\nRispondi chiamando la funzione titoli_task con un titolo per ogni task (stesso indice i).`;
      const sistemaT = `${GLOSSARIO}\n\n${REGOLE_TITOLI}`;
      let titoli: any[] | null = null, usoT: any = null, motoreT = "";
      if (nvKey) {
        const r: any = await chiamaNvidia(nvKey, sistemaT, domandaT, false, STRUMENTO_TITOLI);
        if (r.scheda && Array.isArray(r.scheda.titoli)) { titoli = r.scheda.titoli; usoT = r.uso; motoreT = "nvidia"; }
        else if (!key) return json({ errore: r.errore || "risposta_vuota", messaggio: r.messaggio || "Titoli non riscritti." }, r.status || 502);
      }
      if (!titoli && key) {
        const rr = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
          body: JSON.stringify({ model: MODELLI.veloce, max_tokens: 2000, system: sistemaT, tools: [STRUMENTO_TITOLI], tool_choice: { type: "tool", name: STRUMENTO_TITOLI.name }, messages: [{ role: "user", content: domandaT }] }),
        });
        const oo = await rr.json();
        if (!rr.ok) return json({ errore: "api", messaggio: oo?.error?.message || `Errore ${rr.status}` }, 502);
        titoli = (oo.content || []).find((b: any) => b.type === "tool_use")?.input?.titoli || [];
        usoT = oo.usage; motoreT = "anthropic";
      }
      if (adm) {
        await adm.from("docs").upsert({
          coll: "aiuso", id: `u${mese}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, referente: me.nome,
          data: { giorno: oggi, modello: motoreT === "nvidia" ? NV_MODELLO : MODELLI.veloce, motore: motoreT, tipo: "titoli", uso: usoT || null, costo: motoreT === "anthropic" ? costo(MODELLI.veloce, usoT) : 0, esito: "ok" }, updated_by: u.user.email,
        });
      }
      const pul = (x: any) => String(x || "").replace(/<think>[\s\S]*?<\/think>/g, "").replace(/^["'«\s]+|["'»\s.]+$/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
      return json({ ok: true, motore: motoreT, titoli: (titoli || []).filter((t: any) => t && Number.isInteger(+t.i) && pul(t.titolo)).map((t: any) => ({ i: +t.i, titolo: pul(t.titolo) })) });
    }

    // dossier del cliente costruito dall'app (solo dati che chi chiama può già vedere)
    const storia = String(body.storia || "").slice(0, 24000).trim();

    // briefing prima di un incontro
    if (body.briefing) {
      if (!storia) return json({ errore: "storia_vuota", messaggio: "Non c'è ancora storia per questo cliente." }, 400);
      const giornoB = new Date(oggi + "T12:00:00").toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
      const sistemaB = `${GLOSSARIO}\n\n${REGOLE_BRIEFING}`;
      const domandaB = `OGGI è ${giornoB} (${oggi}). Il briefing è per ${me.nome}.\n\nINCONTRO DA PREPARARE:\n${JSON.stringify(body.briefing).slice(0, 2000)}\n\nSTORIA DEL CLIENTE (dal CRM):\n"""\n${storia}\n"""`;
      let testoB = "", usoB: any = null, cB = 0, modB = "";
      if (motore === "nvidia") {
        const r: any = await testoNvidia(nvKey!, sistemaB, domandaB);
        if (r.errore) return json({ errore: r.errore, messaggio: r.messaggio }, r.status || 502);
        testoB = r.testo; usoB = r.uso; modB = NV_MODELLO;
      } else {
        modB = MODELLI.veloce;
        const rr = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: { "x-api-key": key!, "anthropic-version": "2023-06-01", "content-type": "application/json" },
          body: JSON.stringify({ model: modB, max_tokens: 2500, system: sistemaB, messages: [{ role: "user", content: domandaB }] }),
        });
        const oo = await rr.json();
        if (!rr.ok) return json({ errore: "api", messaggio: oo?.error?.message || `Errore ${rr.status}` }, 502);
        testoB = (oo.content || []).filter((x: any) => x.type === "text").map((x: any) => x.text).join("\n").trim();
        usoB = oo.usage; cB = costo(modB, usoB);
      }
      if (adm) {
        await adm.from("docs").upsert({
          coll: "aiuso", id: `u${mese}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, referente: me.nome,
          data: { giorno: oggi, modello: modB, motore, tipo: "briefing", uso: usoB, costo: cB, esito: testoB ? "ok" : "vuoto" }, updated_by: u.user.email,
        });
      }
      if (!testoB) return json({ errore: "risposta_vuota", messaggio: "Briefing non generato: riprova." }, 502);
      return json({ ok: true, testo: testoB, modello: modB, motore, costo: cB });
    }

    const em = body.email;
    const reg = !em && !!body.registrazione;
    const testo = String(em ? (em.testo || "") : (body.testo || "")).slice(0, reg ? 160000 : 20000).trim();
    if (!em && testo.length < 10) return json({ errore: "testo_corto", messaggio: "Racconta qualcosa di più." }, 400);

    const ctx = body.contesto || {};
    const elenco = (arr: unknown, f: (x: any) => string) => (Array.isArray(arr) ? arr.slice(0, 3000).map(f).join("\n") : "");
    const contesto = `AMMINISTRATORI (id | nome):\n${elenco(ctx.amministratori, (a) => `${a.id} | ${a.nome}`)}

CONDOMINI (id | nome | indirizzo | amministratore id | fase):\n${elenco(ctx.condomini, (c) => `${c.id} | ${c.nome} | ${c.indirizzo || ""} | ${c.amm || ""} | ${c.fase || ""}`)}

IMPIANTI (id | condominio id | descrizione):\n${elenco(ctx.impianti, (i) => `${i.id} | ${i.cond} | ${i.desc || ""}`)}

PARTNER (nome | tipo):\n${elenco(ctx.partner, (p) => `${p.nome} | ${p.tipo || ""}`)}`;

    const giorno = new Date(oggi + "T12:00:00").toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    const pianificato = body.pianificato ? `\nL'utente sta registrando un appuntamento già in agenda: ${JSON.stringify(body.pianificato)}. Usa questi dati se il racconto non dice altro.` : "";
    const storiaTxt = storia ? `\n\nSTORIA DEL CLIENTE (dal CRM, solo per contesto):\n"""\n${storia}\n"""` : "";
    const domanda = em
      ? `OGGI è ${giorno} (${oggi}). Referente Tekne destinatario: ${me.nome}.\n\nEmail ricevuta da ${em.nome || ""} <${em.da || ""}> il ${em.data || ""}.\nOggetto: ${em.oggetto || ""}\nTesto:\n"""\n${testo || "(vuoto)"}\n"""\n\nRegistrala come evento di tipo Email (rilevante=false se non riguarda clienti, condomini o impianti).`
      : reg
        ? `OGGI è ${giorno} (${oggi}). Referente Tekne presente all'incontro: ${me.nome}.${pianificato}${storiaTxt}\n\nREGISTRAZIONE dell'incontro (trascrizione automatica, più persone, può contenere errori sui nomi):\n"""\n${testo}\n"""`
        : `OGGI è ${giorno} (${oggi}). Referente Tekne che racconta: ${me.nome}.${pianificato}${storiaTxt}\n\nRacconto (trascrizione vocale o messaggio, può contenere errori):\n"""\n${testo}\n"""`;
    if (motore === "nvidia") {
      const ris: any = await chiamaNvidia(nvKey!, `${GLOSSARIO}\n\n${REGOLE}\n\nRispondi SOLO chiamando la funzione registra_evento, in italiano.\n\n${contesto}`, domanda, body.modello === "preciso");
      if (adm) {
        await adm.from("docs").upsert({
          coll: "aiuso", id: `u${mese}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, referente: me.nome,
          data: { giorno: oggi, modello: NV_MODELLO, motore, tipo: em ? "email" : reg ? "registrazione" : "racconto", uso: ris.uso || null, costo: 0, esito: ris.errore || "ok" }, updated_by: u.user.email,
        });
      }
      if (ris.errore) return json({ errore: ris.errore, messaggio: ris.messaggio }, ris.status || 502);
      return json({ ok: true, scheda: ris.scheda, modello: NV_MODELLO, motore, uso: ris.uso, costo: 0, speso, tetto });
    }
    const modello = MODELLI[body.modello] || MODELLI.veloce;

    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: modello,
        max_tokens: reg ? 8000 : 4000,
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
        data: { giorno: oggi, modello, tipo: em ? "email" : reg ? "registrazione" : "racconto", uso: out.usage, costo: c }, updated_by: u.user.email,
      });
    }
    const tool = (out.content || []).find((x: any) => x.type === "tool_use");
    if (!tool) return json({ errore: "risposta_vuota", messaggio: "L'AI non ha restituito una scheda." }, 502);
    return json({ ok: true, scheda: tool.input, modello, motore, uso: out.usage, costo: c, speso: speso + c, tetto });
  } catch (e) {
    return json({ errore: "interno", messaggio: String((e as Error)?.message || e) }, 500);
  }
});
