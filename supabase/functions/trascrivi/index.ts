// Edge Function "trascrivi": trascrive la registrazione audio di un incontro con AssemblyAI (server in UE),
// usando come parole chiave i nomi del CRM legati all'incontro (amministratore, condomini, impianti, persone).
// Il testo trascritto torna all'app, che lo passa a "incontro-ai" per la scheda "Controlla e conferma".
//
// Tre azioni, solo per chi è nel team:
//   1. "carica"  (corpo = il file audio, intestazione x-tkb-azione: carica): il file passa in streaming ad AssemblyAI
//                e NON viene salvato nel CRM. Risponde { upload_url }.
//   2. "avvia"   { azione:"avvia", upload_url, parole[] }: avvia la trascrizione. Risponde { id }.
//   3. "stato"   { azione:"stato", id }: a lavoro finito risponde { stato:"completed", testo, durata }.
//   4. "elimina" { azione:"elimina", id }: l'app la chiama appena ha salvato il testo; cancella audio e testo
//                dai server di AssemblyAI, così la registrazione resta solo nel CRM.
// Segreto richiesto: ASSEMBLYAI_API_KEY. Costi registrati in docs coll "aiuso" e conteggiati nel tetto di spesa.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const AAI = "https://api.eu.assemblyai.com"; // residenza dei dati in UE, stesso prezzo
const MODELLO = "assemblyai-stt-3-7";
// dollari per ora di audio: trascrizione 0,21 + parole chiave 0,05 + riconoscimento di chi parla 0,02
const PREZZO_ORA = 0.28;
const TETTO_DEFAULT = 10;
const MAX_BYTE = 500 * 1024 * 1024;

const ORIGINI = ["https://tkb-crm.pages.dev", "http://localhost:8788", "https://crm.test"];
function cors(origin: string | null) {
  const ok = origin && (ORIGINI.includes(origin) || origin.endsWith(".tkb-crm.pages.dev"));
  return {
    "Access-Control-Allow-Origin": ok ? origin! : ORIGINI[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-tkb-azione",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
const chiave = (nome: string, lista: string) => {
  const v = Deno.env.get(nome);
  if (v) return v;
  try { return Object.values(JSON.parse(Deno.env.get(lista) || "{}"))[0] as string || ""; } catch (_) { return ""; }
};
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

// parole chiave: al massimo 1000 voci, ognuna di al massimo 6 parole, senza doppioni
function pulisciParole(lista: unknown): string[] {
  if (!Array.isArray(lista)) return [];
  const visti = new Set<string>(), out: string[] = [];
  for (const x of lista) {
    const t = String(x || "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (t.length < 2 || t.split(" ").length > 6) continue;
    const k = t.toLowerCase();
    if (visti.has(k)) continue;
    visti.add(k); out.push(t);
    if (out.length >= 1000) break;
  }
  return out;
}

const mmss = (ms: number) => { const s = Math.floor((ms || 0) / 1000); return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`; };
// testo leggibile per l'AI e per chi rilegge: un paragrafo per ogni intervento, con chi parla e il minuto
function testoDa(t: any): string {
  const U = Array.isArray(t?.utterances) ? t.utterances : [];
  if (U.length) return U.map((u: any) => `[${mmss(u.start)}] Persona ${u.speaker}: ${String(u.text || "").trim()}`).join("\n");
  return String(t?.text || "").trim();
}

Deno.serve(async (req) => {
  const h = cors(req.headers.get("origin"));
  if (req.method === "OPTIONS") return new Response("ok", { headers: h });
  const json = (o: unknown, status = 200) =>
    new Response(JSON.stringify(o), { status, headers: { ...h, "Content-Type": "application/json" } });
  try {
    const aai = Deno.env.get("ASSEMBLYAI_API_KEY");
    if (!aai) return json({ errore: "chiave_mancante", messaggio: "Manca la chiave di AssemblyAI: aggiungi il segreto ASSEMBLYAI_API_KEY nelle Edge Functions di Supabase." }, 503);

    // chi chiama deve essere un membro del team
    const url = Deno.env.get("SUPABASE_URL")!;
    const auth = req.headers.get("Authorization") || "";
    const pub = req.headers.get("apikey") || chiave("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS");
    const sb = createClient(url, pub, { global: { headers: { Authorization: auth } } });
    const { data: u } = await sb.auth.getUser();
    if (!u?.user) return json({ errore: "non_autenticato" }, 401);
    const { data: me } = await sb.from("membri").select("nome,ruolo").eq("email", u.user.email!.toLowerCase()).maybeSingle();
    if (!me) return json({ errore: "non_nel_team" }, 403);
    if (me.ruolo === "Supervisore") return json({ errore: "sola_lettura", messaggio: "Il ruolo Supervisore è in sola lettura." }, 403);

    const svc = chiave("SUPABASE_SECRET_KEYS_X", "SUPABASE_SECRET_KEYS") || chiave("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS");
    const adm = svc ? clientServizio(url, svc) : null;
    const oggi = new Date().toISOString().slice(0, 10), mese = oggi.slice(0, 7);

    // ---- 1. caricamento del file, in streaming verso AssemblyAI ----
    if ((req.headers.get("x-tkb-azione") || "") === "carica") {
      const lung = Number(req.headers.get("content-length") || 0);
      if (lung > MAX_BYTE) return json({ errore: "troppo_grande", messaggio: "Il file supera 500 MB: registra in qualità compressa o dividi la registrazione." }, 413);
      if (!req.body) return json({ errore: "vuoto", messaggio: "Nessun file ricevuto." }, 400);
      const r = await fetch(`${AAI}/v2/upload`, {
        method: "POST",
        headers: { authorization: aai, "content-type": "application/octet-stream" },
        body: req.body,
        // @ts-ignore: necessario per inoltrare il corpo in streaming
        duplex: "half",
      });
      const o = await r.json().catch(() => ({}));
      if (!r.ok || !o.upload_url) return json({ errore: "caricamento", messaggio: o?.error || `Caricamento non riuscito (${r.status}).` }, 502);
      return json({ ok: true, upload_url: o.upload_url });
    }

    const body = await req.json();

    // ---- 2. avvio della trascrizione ----
    if (body.azione === "avvia") {
      const audio = String(body.upload_url || "");
      if (!/^https:\/\/[^/]*assemblyai\.com\//.test(audio)) return json({ errore: "file", messaggio: "File audio non valido." }, 400);
      if (adm) {
        const { data: cfg } = await adm.from("docs").select("data").eq("coll", "config").eq("id", "ai").maybeSingle();
        const tetto = cfg?.data?.tetto != null && cfg.data.tetto !== "" ? Number(cfg.data.tetto) : TETTO_DEFAULT;
        const { data: righe } = await adm.from("docs").select("data").eq("coll", "aiuso").like("id", `u${mese}%`);
        const speso = (righe || []).reduce((s: number, x: any) => s + (Number(x.data?.costo) || 0), 0);
        if (tetto > 0 && speso >= tetto) return json({ errore: "tetto", messaggio: `Raggiunto il tetto di spesa di ${tetto} $ per questo mese (speso circa ${speso.toFixed(2)} $). Si può alzare in Impostazioni → Registrazione con AI.` }, 402);
      }
      const parole = pulisciParole(body.parole);
      const richiesta: Record<string, unknown> = { audio_url: audio, language_code: "it", speaker_labels: true, speech_models: [MODELLO] };
      if (parole.length) richiesta.keyterms_prompt = parole;
      let r = await fetch(`${AAI}/v2/transcript`, { method: "POST", headers: { authorization: aai, "content-type": "application/json" }, body: JSON.stringify(richiesta) });
      let o = await r.json().catch(() => ({}));
      // se il modello indicato non è accettato, riprova con quello predefinito del servizio
      if (r.status === 400 && /speech_model/i.test(String(o?.error || ""))) {
        delete richiesta.speech_models;
        r = await fetch(`${AAI}/v2/transcript`, { method: "POST", headers: { authorization: aai, "content-type": "application/json" }, body: JSON.stringify(richiesta) });
        o = await r.json().catch(() => ({}));
      }
      if (!r.ok || !o.id) return json({ errore: "api", messaggio: o?.error || `Trascrizione non avviata (${r.status}).` }, 502);
      return json({ ok: true, id: o.id, parole: parole.length });
    }

    // ---- 3. stato e risultato ----
    if (body.azione === "stato") {
      const id = String(body.id || "");
      if (!/^[A-Za-z0-9-]{8,80}$/.test(id)) return json({ errore: "id", messaggio: "Trascrizione non trovata." }, 400);
      const r = await fetch(`${AAI}/v2/transcript/${id}`, { headers: { authorization: aai } });
      const t = await r.json().catch(() => ({}));
      if (r.status === 404) return json({ errore: "non_trovata", messaggio: "Trascrizione non più disponibile: ricarica il file." }, 404);
      if (!r.ok) return json({ errore: "api", messaggio: t?.error || `Errore ${r.status}` }, 502);
      if (t.status === "error") return json({ ok: false, stato: "error", messaggio: t.error || "Trascrizione non riuscita." });
      if (t.status !== "completed") return json({ ok: true, stato: t.status || "processing" });
      const durata = Number(t.audio_duration) || 0;
      const testo = testoDa(t);
      const costo = (durata / 3600) * PREZZO_ORA;
      if (adm) {
        await adm.from("docs").upsert({
          // id fisso per trascrizione: se lo stato viene richiesto di nuovo il costo non si conta due volte
          coll: "aiuso", id: `u${mese}-tr-${id}`, referente: me.nome,
          data: { giorno: oggi, modello: MODELLO, motore: "assemblyai", tipo: "trascrizione", durata, costo, esito: "ok" }, updated_by: u.user.email,
        });
      }
      return json({ ok: true, stato: "completed", testo, durata, costo, persone: new Set((t.utterances || []).map((x: any) => x.speaker)).size });
    }

    // ---- 4. cancellazione da AssemblyAI (privacy) ----
    if (body.azione === "elimina") {
      const id = String(body.id || "");
      if (!/^[A-Za-z0-9-]{8,80}$/.test(id)) return json({ errore: "id" }, 400);
      const r = await fetch(`${AAI}/v2/transcript/${id}`, { method: "DELETE", headers: { authorization: aai } });
      return json({ ok: r.ok || r.status === 404 });
    }

    return json({ errore: "azione", messaggio: "Azione non riconosciuta." }, 400);
  } catch (e) {
    return json({ errore: "interno", messaggio: String((e as Error)?.message || e) }, 500);
  }
});
