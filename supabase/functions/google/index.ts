// Edge Function "google": Gmail e Google Calendar collegati al gestionale lato server.
// · azione "collega"  (utente)  → indirizzo di Google per dare il consenso una volta sola
// · GET con ?code=…            → ritorno da Google: salva il token di rinnovo (mai visibile agli utenti)
// · azione "stato" / "scollega" / "sync_ora" (utente)
// · azione "sync" (pianificazione ogni 10 minuti, header x-tkb-servizio) → per ogni account collegato:
//     posta nuova da amministratori e fornitori → proposte da confermare (coll "posta", stato "Proposta");
//     incontri del gestionale → Google Calendar; appuntamenti Google con contatti del CRM → incontri;
//     spostamenti e annullamenti nei due sensi; altri impegni → "occupato" in Agenda (coll "impegni").
// Segreti: GOOGLE_CLIENT_SECRET (obbligatorio), GOOGLE_CLIENT_ID (facoltativo), APP_URL (facoltativo).
// Da pubblicare con "Verify JWT" disattivato: il ritorno da Google arriva senza login; ogni azione verifica da sé chi chiama.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const CLIENT_ID = Deno.env.get("GOOGLE_CLIENT_ID") || "733942735956-pr7s03p160e1uufum8ogcdsl22h1o53f.apps.googleusercontent.com";
const APP = (Deno.env.get("APP_URL") || "https://tkb-crm.pages.dev").replace(/\/$/, "");
const URL_SB = Deno.env.get("SUPABASE_URL")!;
const REDIRECT = `${URL_SB}/functions/v1/google`;
const SCOPES = ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/calendar.events"];
const TZ = "Europe/Rome";
const ORIGINI = ["https://tkb-crm.pages.dev", "http://localhost:8788", "https://crm.test"];
const MAIL_GENERICI = new Set("gmail.com googlemail.com libero.it hotmail.it hotmail.com outlook.it outlook.com live.it live.com yahoo.it yahoo.com alice.it tin.it virgilio.it tiscali.it fastwebnet.it email.it icloud.com me.com pec.it legalmail.it postecert.it arubapec.it pec.aruba.it teknesco.it teknespa.it tiscalinet.it inwind.it katamail.com".split(" "));
const MAX_AI = 4; // proposte per account a ogni giro (ogni 10 minuti)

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
const SVC = chiave("SUPABASE_SECRET_KEYS_X", "SUPABASE_SECRET_KEYS") || chiave("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS");
const ANON = chiave("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS");
// per chiamare l'altra funzione serve un JWT valido (la vecchia chiave anon); se manca si prova con la chiave pubblica
const ANON_JWT = [Deno.env.get("SUPABASE_ANON_KEY") || "", ANON].find((k) => k && isJwt(k)) || ANON;
const adm = clientServizio(URL_SB, SVC);

function cors(origin: string | null) {
  const ok = origin && (ORIGINI.includes(origin) || origin.endsWith(".tkb-crm.pages.dev"));
  return {
    "Access-Control-Allow-Origin": ok ? origin! : ORIGINI[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
  };
}

// ---------- utilità ----------
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64uDec = (s: string) => { const x = s.replace(/-/g, "+").replace(/_/g, "/"); try { return new TextDecoder().decode(Uint8Array.from(atob(x), (c) => c.charCodeAt(0))); } catch (_) { return ""; } };
async function segreto() { const { data } = await adm.from("servizio_cfg").select("v").eq("k", "cron").maybeSingle(); return data?.v || ""; }
async function firma(testo: string, key: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(testo))));
}
const pad = (n: number) => String(n).padStart(2, "0");
// data e ora a Roma
function roma(d: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("it-IT", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return { data: `${p.year}-${p.month}-${p.day}`, ora: `${p.hour}:${p.minute}` };
}
const oggi = () => roma(new Date()).data;
const addDays = (d: string, n: number) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const hm = (s: string) => { const [h, m] = String(s || "0:0").split(":").map(Number); return (h || 0) * 60 + (m || 0); };
const mh = (n: number) => `${pad(Math.floor(n / 60))}:${pad(n % 60)}`;
const norm = (s: string) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const dom = (e: string) => (e.split("@")[1] || "").toLowerCase();

async function gToken(refresh: string, secret: string) {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: secret, refresh_token: refresh, grant_type: "refresh_token" }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw { code: j.error || "token", message: j.error === "invalid_grant" ? "Accesso Google revocato o scaduto: ricollega Google in Impostazioni" : (j.error_description || "Rinnovo dell'accesso Google non riuscito") };
  return j.access_token as string;
}
async function gJ(tok: string, url: string, opt: RequestInit = {}) {
  const r = await fetch(url, { ...opt, headers: { ...(opt.headers || {}), Authorization: "Bearer " + tok, ...(opt.body ? { "Content-Type": "application/json" } : {}) } });
  if (r.status === 204) return {};
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw { code: "api", status: r.status, message: j?.error?.message || ("Errore Google " + r.status) };
  return j;
}

// ---------- dati del gestionale ----------
async function carica(coll: string, cols = "id,referente,data") {
  const out: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await adm.from("docs").select(cols).eq("coll", coll).range(from, from + 999);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out.map((r: any) => ({ ...(r.data || {}), id: r.id, referente: r.referente ?? r.data?.referente }));
}
const ammName = (a: any) => a ? (a.cognome && a.ragioneSociale && !String(a.ragioneSociale).toLowerCase().includes(String(a.cognome).toLowerCase().split(" ")[0]) ? `${a.ragioneSociale} (${a.cognome})` : a.ragioneSociale || [a.nome, a.cognome].filter(Boolean).join(" ")) : "";
const ammShort = (a: any) => a ? (a.cognome || a.ragioneSociale || "") : "";
const impDesc = (i: any) => [i.tipo, i.marca, i.anno, i.combustibile, i.potenza ? i.potenza + " kW" : "", i.contrattoEsistente ? "contratto " + i.contrattoEsistente : ""].filter(Boolean).join(" · ") || "Impianto";
function mio(x: any, nome: string) { return x.referente === nome || (Array.isArray(x.referenti) && x.referenti.includes(nome)); }

function indiceMail(A: any[], P: any[]) {
  const em: Record<string, any> = {}, dm: Record<string, any> = {};
  const add = (e: any, v: any) => { e = String(e?.email || e || "").trim().toLowerCase(); if (!e.includes("@")) return; em[e] = em[e] || v; const d = dom(e); if (d && !MAIL_GENERICI.has(d) && !/pec|legalmail|cert/.test(d)) dm[d] = dm[d] || v; };
  for (const a of A) { for (const x of (Array.isArray(a.email) ? a.email : a.email ? [a.email] : [])) add(x, { k: "a", id: a.id }); for (const d of (a.domini || [])) { const dd = String(d).toLowerCase().replace(/^@/, ""); if (dd && !MAIL_GENERICI.has(dd)) dm[dd] = dm[dd] || { k: "a", id: a.id }; } }
  for (const p of P) add(p.email, { k: "p", id: p.id });
  return { em, dm, chi: (e: string) => em[e] || dm[dom(e)] || null };
}

function testoMail(payload: any) {
  const pl: string[] = [], ht: string[] = [];
  const walk = (p: any) => { if (!p) return; if (p.body?.data) { if (p.mimeType === "text/plain") pl.push(b64uDec(p.body.data)); else if (p.mimeType === "text/html") ht.push(b64uDec(p.body.data)); } (p.parts || []).forEach(walk); };
  walk(payload);
  let t = pl.join("\n");
  if (!t && ht.length) t = ht.join("\n").replace(/<(style|script)[\s\S]*?<\/\1>/gi, "").replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"');
  t = t.replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const cut = t.search(/\n(Il giorno .{5,120}ha scritto:|On .{5,120}wrote:|-{3,} ?Messaggio originale|-{3,} ?Original Message|Da: .{3,100}\n(Inviato|Data):)/);
  if (cut > 150) t = t.slice(0, cut);
  return t.slice(0, 8000);
}

// ---------- calendario ----------
const calHash = (m: any) => JSON.stringify([m.data, m.ora, m.durata, m.tipo, m.stato, m.amministratoreId, m.partner, m.luogo, m.temi, (m.punti || []).map((p: any) => p.condominioId)]);
function calBody(m: any, BY: Record<string, any>) {
  const conds = (m.punti || []).map((p: any) => BY[p.condominioId]).filter(Boolean);
  const a = BY[m.amministratoreId];
  const tit = [m.tipo, ammShort(a) || m.partner, conds.map((c: any) => c.nome).join(", ")].filter(Boolean).join(" · ");
  const loc = m.luogo && !conds.some((c: any) => c.nome === m.luogo) ? m.luogo : conds.map((c: any) => `${c.indirizzo || c.nome}, ${c.citta || "Genova"}`).join(" / ");
  const desc = [m.temi, m.partecipanti ? "Partecipanti: " + m.partecipanti : "", "Scheda nel gestionale: " + APP + "/#inc-" + m.id].filter(Boolean).join("\n\n");
  let start: any, end: any;
  if (m.ora) { const s = hm(m.ora); start = { dateTime: `${m.data}T${m.ora}:00`, timeZone: TZ }; end = { dateTime: `${m.data}T${mh(Math.min(s + (+m.durata || 60), 23 * 60 + 59))}:00`, timeZone: TZ }; }
  else { start = { date: m.data }; end = { date: addDays(m.data, 1) }; }
  return { summary: tit || "Appuntamento", location: loc, description: desc, start, end, extendedProperties: { private: { tkbId: m.id } } };
}
function tipoDa(ev: any) {
  const t = norm((ev.summary || "") + " " + (ev.description || ""));
  if (/sopralluog/.test(t)) return "Sopralluogo";
  if (/assemblea/.test(t)) return "Assemblea";
  if (/telefon|chiamat/.test(t)) return "Telefonata";
  if (ev.hangoutLink || ev.conferenceData || /video|meet|teams|zoom/.test(t)) return "Videochiamata";
  if (/intervent|manutenz/.test(t)) return "Intervento";
  return "Incontro";
}
const quando = (ev: any) => {
  if (!ev.start?.dateTime) return null;
  const a = new Date(ev.start.dateTime), b = new Date(ev.end?.dateTime || ev.start.dateTime);
  const ra = roma(a);
  return { data: ra.data, ora: ra.ora, durata: Math.max(5, Math.round((+b - +a) / 60000)) };
};

async function doc(coll: string, o: any, referente: string | null, by = "google") {
  const { error } = await adm.from("docs").upsert({ coll, id: o.id, referente, data: o, updated_by: by });
  if (error) throw error;
}

// ---------- sincronizzazione di un account ----------
async function syncUno(conn: any, D: any, secret: string, cronKey: string, scad: number) {
  const es: any = { mail: 0, proposte: 0, inviati: 0, aggiornati: 0, annullati: 0, importati: 0, impegni: 0 };
  const { data: me } = await adm.from("membri").select("nome,ruolo").eq("email", conn.email).maybeSingle();
  if (!me) throw { message: "Non sei più nel team del gestionale" };
  const nome = me.nome, vede = ["Gestore", "Supervisore"].includes(me.ruolo);
  const tok = await gToken(conn.refresh_token, secret);
  const BY: Record<string, any> = D.BY;
  const oggiS = oggi();

  // --- posta ---
  const I = D.mailIdx;
  const dopo = conn.mail_dopo ? Math.floor(conn.mail_dopo / 1000) + 1 : Math.floor(Date.now() / 1000) - 7 * 86400;
  const q = `after:${dopo} -in:sent -in:chats -in:drafts -category:promotions -category:social -category:forums`;
  const L = await gJ(tok, "https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=60&q=" + encodeURIComponent(q));
  let maxT = conn.mail_dopo || 0, ai = 0;
  const ids = (L.messages || []).map((m: any) => m.id).reverse(); // dalle più vecchie
  for (const id of ids) {
    if (Date.now() > scad) break;
    if (D.posta.has("m" + id)) continue;
    const m = await gJ(tok, `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`);
    const H: Record<string, string> = {};
    for (const x of m.payload?.headers || []) H[x.name.toLowerCase()] = x.value;
    const fr = H.from || "", em = ((fr.match(/<([^>]+)>/) || [])[1] || fr).trim().toLowerCase();
    const t = +m.internalDate || Date.now();
    const who = I.chi(em);
    if (!who) { maxT = Math.max(maxT, t); continue; }
    if (ai >= MAX_AI) break; // le altre al prossimo giro: mail_dopo resta indietro
    es.mail++;
    const full = await gJ(tok, `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`);
    const testo = testoMail(full.payload) || m.snippet || "";
    const nomeMitt = fr.replace(/<[^>]+>/, "").replace(/"/g, "").trim() || em;
    const giorno = roma(new Date(t)).data;
    const base: any = { id: "m" + id, gmailId: id, thread: m.threadId, da: em, nome: nomeMitt, oggetto: H.subject || "(senza oggetto)", data: giorno, ora: roma(new Date(t)).ora,
      ammId: who.k === "a" ? who.id : "", partnerId: who.k === "p" ? who.id : "", referente: nome, snippet: String(m.snippet || "").slice(0, 300), testo: testo.slice(0, 4000), fonte: "server", stato: "Nuova" };
    // proposta dell'assistente (stessa funzione dell'app, per conto di chi riceve la mail)
    ai++;
    try {
      const r = await fetch(`${URL_SB}/functions/v1/incontro-ai`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + ANON_JWT, apikey: ANON, "x-tkb-servizio": cronKey, "x-tkb-utente": conn.email },
        body: JSON.stringify({ email: { da: em, nome: nomeMitt, oggetto: base.oggetto, data: giorno, testo }, oggi: oggiS, contesto: contesto(D, nome, vede) }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.scheda) { base.scheda = j.scheda; base.stato = j.scheda.rilevante === false ? "Non rilevante" : "Proposta"; if (base.stato === "Proposta") es.proposte++; }
      else base.erroreAi = j.messaggio || j.errore || ("errore " + r.status);
    } catch (e) { base.erroreAi = String((e as any)?.message || e); }
    await doc("posta", base, nome);
    D.posta.add(base.id);
    maxT = Math.max(maxT, t);
  }
  if (maxT && maxT !== conn.mail_dopo) await adm.from("google_conn").update({ mail_dopo: maxT }).eq("email", conn.email);

  // --- calendario: annullamenti dalla coda (incontri cancellati nel gestionale) ---
  const CAL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
  const { data: coda } = await adm.from("google_coda").select("id,gcal_id").eq("email", conn.email).limit(50);
  for (const c of coda || []) {
    try { await gJ(tok, CAL + "/" + encodeURIComponent(c.gcal_id), { method: "DELETE" }); es.annullati++; } catch (e: any) { if (!(e.status === 404 || e.status === 410)) continue; }
    await adm.from("google_coda").delete().eq("id", c.id);
  }

  // --- calendario: dal gestionale a Google ---
  const ieri = addDays(oggiS, -1);
  for (const m of D.incontri) {
    if (Date.now() > scad) break;
    if (m.referente !== nome || !m.data) continue;
    const owner = m.gcalOwner ? String(m.gcalOwner).toLowerCase() : "";
    if (m.gcalId && owner && owner !== conn.email) continue;
    try {
      if (m.stato === "Annullato" || m.privatoCal) {
        if (m.gcalId) { try { await gJ(tok, CAL + "/" + encodeURIComponent(m.gcalId), { method: "DELETE" }); } catch (e: any) { if (!(e.status === 404 || e.status === 410)) throw e; } const n = { ...m, gcalId: "", gcalH: calHash(m) }; await doc("incontri", n, m.referente); Object.assign(m, n); es.annullati++; }
        continue;
      }
      if (m.data < ieri && !m.gcalId) continue;
      if (!m.gcalId && m.stato !== "Pianificato") continue;
      if (m.gcalId && calHash(m) === m.gcalH) continue;
      let ev: any = null;
      if (m.gcalId) { try { ev = await gJ(tok, CAL + "/" + encodeURIComponent(m.gcalId), { method: "PATCH", body: JSON.stringify(calBody(m, BY)) }); } catch (e: any) { if (!(e.status === 404 || e.status === 410)) throw e; } }
      if (!ev) { ev = await gJ(tok, CAL, { method: "POST", body: JSON.stringify(calBody(m, BY)) }); es.inviati++; } else es.aggiornati++;
      const n = { ...m, gcalId: ev.id, gcalH: calHash(m), gcalOwner: conn.email, gcalAgg: ev.updated || "" };
      await doc("incontri", n, m.referente); Object.assign(m, n);
    } catch (e) { console.warn("calendario →", m.id, (e as any)?.message || e); }
  }

  // --- promemoria con l'ora: avviso in Google Calendar (e aggiornato se cambia) ---
  const promH = (t: any) => JSON.stringify([t.titolo, t.scadenza, t.ora, t.descrizione || ""]);
  for (const t of D.task) {
    if (Date.now() > scad) break;
    if (!(t.promemoria || t.origine === "Promemoria") || t.referente !== nome || t.stato === "Completata") continue;
    const own = t.calOwner ? String(t.calOwner).toLowerCase() : "";
    if (own && own !== conn.email) continue;
    try {
      if (!t.ora || !t.scadenza) {
        if (t.calEventId) { try { await gJ(tok, CAL + "/" + encodeURIComponent(t.calEventId), { method: "DELETE" }); } catch (_) { /* già tolto */ } const n = { ...t, calEventId: "", calH: "" }; await doc("task", n, t.referente); Object.assign(t, n); }
        continue;
      }
      if (t.scadenza < ieri || (t.calEventId && t.calH === promH(t))) continue;
      const st = hm(t.ora);
      const body = { summary: "⏰ " + t.titolo, description: [t.descrizione, "Nel gestionale: " + APP + "/#task"].filter(Boolean).join("\n\n"),
        start: { dateTime: `${t.scadenza}T${t.ora}:00`, timeZone: TZ }, end: { dateTime: `${t.scadenza}T${mh(Math.min(st + 15, 23 * 60 + 59))}:00`, timeZone: TZ },
        reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 0 }] }, extendedProperties: { private: { tkbTask: t.id } } };
      let ev: any = null;
      if (t.calEventId) { try { ev = await gJ(tok, CAL + "/" + encodeURIComponent(t.calEventId), { method: "PATCH", body: JSON.stringify(body) }); } catch (e: any) { if (!(e.status === 404 || e.status === 410)) throw e; } }
      if (!ev) ev = await gJ(tok, CAL, { method: "POST", body: JSON.stringify(body) });
      const n = { ...t, calEventId: ev.id, calH: promH(t), calOwner: conn.email };
      await doc("task", n, t.referente); Object.assign(t, n); es.promemoria = (es.promemoria || 0) + 1;
    } catch (e) { console.warn("promemoria →", t.id, (e as any)?.message || e); }
  }

  // --- calendario: da Google al gestionale + impegni per l'Agenda ---
  const tMin = new Date(Date.now() - 2 * 86400000).toISOString(), tMax = new Date(Date.now() + 90 * 86400000).toISOString();
  const evs: any[] = [];
  let pt = "";
  for (let i = 0; i < 5; i++) {
    const j = await gJ(tok, `${CAL}?singleEvents=true&showDeleted=true&maxResults=2500&timeMin=${encodeURIComponent(tMin)}&timeMax=${encodeURIComponent(tMax)}${pt ? "&pageToken=" + pt : ""}`);
    evs.push(...(j.items || []));
    if (!j.nextPageToken) break;
    pt = j.nextPageToken;
  }
  const byGcal: Record<string, any> = {};
  for (const m of D.incontri) if (m.gcalId) byGcal[m.gcalId] = m;
  const visC = D.condomini.filter((c: any) => vede || mio(c, nome));
  const nomiC = visC.map((c: any) => ({ c, n: norm(c.nome) })).filter((x: any) => x.n.length >= 6);
  const nomiA = D.amministratori.map((a: any) => ({ a, n: norm(a.ragioneSociale || [a.nome, a.cognome].filter(Boolean).join(" ")) })).filter((x: any) => x.n.length >= 8);
  const impegni: any[] = [];
  for (const ev of evs) {
    const pv = ev.extendedProperties?.private || {};
    if (pv.tkbTask) {
      // promemoria cancellato nel gestionale: si toglie anche l'avviso (solo quelli futuri)
      if (ev.status !== "cancelled" && !D.taskById[pv.tkbTask] && ev.start?.dateTime && new Date(ev.start.dateTime).getTime() > Date.now()) {
        try { await gJ(tok, CAL + "/" + encodeURIComponent(ev.id), { method: "DELETE" }); es.annullati++; } catch (_) { /* già tolto */ }
      }
      continue;
    }
    const crmId = pv.tkbId || "";
    const m = crmId ? D.byId[crmId] : byGcal[ev.id];
    const w = quando(ev);
    if (ev.status === "cancelled") {
      if (m && m.stato !== "Annullato" && m.gcalId === ev.id && m.data >= ieri) {
        const n = { ...m, stato: "Annullato", gcalId: "", eventi: [...(m.eventi || [])], note: [m.note, `Annullato in Google Calendar il ${oggiS}`].filter(Boolean).join("\n") };
        n.gcalH = calHash(n); await doc("incontri", n, m.referente); Object.assign(m, n); es.annullati++;
      }
      continue;
    }
    if (m) {
      // spostato su Google → aggiorna il gestionale
      if (w && m.gcalId === ev.id && (m.data !== w.data || (m.ora || "") !== w.ora || (+m.durata || 60) !== w.durata) && ev.updated && ev.updated !== m.gcalAgg) {
        const n = { ...m, data: w.data, ora: w.ora, durata: w.durata };
        if (ev.location && m.origine === "Google") n.luogo = ev.location;
        n.gcalH = calHash(n); n.gcalAgg = ev.updated;
        await doc("incontri", n, m.referente); Object.assign(m, n); es.aggiornati++;
      }
      continue;
    }
    if (!w) continue; // giornata intera senza legame col CRM: ignorata
    const me1 = (ev.attendees || []).find((x: any) => x.self);
    if (me1 && me1.responseStatus === "declined") continue;
    // appuntamento preso su Google: è con un contatto del CRM?
    let ammId = "", partner = "", condId = "";
    for (const at of ev.attendees || []) { if (at.self) continue; const c = D.mailIdx.chi(String(at.email || "").toLowerCase()); if (c) { if (c.k === "a") ammId = ammId || c.id; else partner = partner || (BY[c.id]?.nome || ""); } }
    const testo = " " + norm((ev.summary || "") + " " + (ev.location || "")) + " ";
    const hitC = nomiC.find((x: any) => testo.includes(" " + x.n + " "));
    if (hitC) { condId = hitC.c.id; ammId = ammId || hitC.c.amministratoreId || ""; }
    if (!ammId && !condId) { const hitA = nomiA.find((x: any) => testo.includes(" " + x.n + " ")); if (hitA) ammId = hitA.a.id; }
    if (!ammId && !condId && !partner) {
      if (ev.transparency !== "transparent" && ev.start?.dateTime) {
        const a = new Date(ev.start.dateTime), b = new Date(ev.end?.dateTime || ev.start.dateTime);
        const ra = roma(a), rb = roma(b);
        if (ra.data === rb.data) impegni.push({ id: ev.id, d: ra.data, s: hm(ra.ora), e: hm(rb.ora), tit: ev.summary || "Impegno", href: ev.htmlLink || "" });
        else { impegni.push({ id: ev.id, d: ra.data, s: hm(ra.ora), e: 24 * 60, tit: ev.summary || "Impegno", href: ev.htmlLink || "" }); impegni.push({ id: ev.id, d: rb.data, s: 0, e: hm(rb.ora), tit: ev.summary || "Impegno", href: ev.htmlLink || "" }); }
      }
      continue;
    }
    if (w.data < ieri) continue;
    const id = "ig" + (await firma(ev.id, "tkb")).slice(0, 14).replace(/[^a-zA-Z0-9]/g, "x");
    const n: any = {
      id, data: w.data, ora: w.ora, durata: w.durata, tipo: tipoDa(ev), stato: "Pianificato", amministratoreId: ammId, partner,
      referente: nome, luogo: ev.location || "", partecipanti: (ev.attendees || []).filter((x: any) => !x.self).map((x: any) => x.displayName || x.email).join(", "),
      temi: [ev.summary, String(ev.description || "").replace(/<[^>]+>/g, " ").slice(0, 1500)].filter(Boolean).join("\n"),
      punti: condId ? [{ condominioId: condId, note: "" }] : [], resoconto: "", origine: "Google", gcalId: ev.id, gcalOwner: conn.email, gcalAgg: ev.updated || "", creata: oggiS,
    };
    n.gcalH = calHash(n);
    await doc("incontri", n, nome); D.incontri.push(n); D.byId[n.id] = n; byGcal[ev.id] = n; es.importati++;
  }
  // impegni Google (non legati al CRM) per l'Agenda: visibili solo a te (nascosti al supervisore)
  es.impegni = impegni.length;
  await doc("impegni", { id: "g-" + conn.email, items: impegni, aggiornato: new Date().toISOString(), privato: true, referente: nome }, nome);
  return es;
}

function contesto(D: any, nome: string, vede: boolean) {
  const C = D.condomini.filter((c: any) => vede || mio(c, nome));
  const ids = new Set(C.map((c: any) => c.amministratoreId));
  return {
    amministratori: D.amministratori.filter((a: any) => vede || mio(a, nome) || ids.has(a.id) || !a.referente).map((a: any) => ({ id: a.id, nome: ammName(a) })),
    condomini: C.map((c: any) => ({ id: c.id, nome: c.nome, indirizzo: c.indirizzo && c.indirizzo !== c.nome ? c.indirizzo : "", amm: c.amministratoreId || "", fase: c.stato })),
    impianti: C.flatMap((c: any) => (c.impianti || []).map((i: any, k: number) => ({ id: i.id || `${c.id}-i${k}`, cond: c.id, desc: impDesc(i) }))),
    partner: D.partner.map((p: any) => ({ nome: p.nome, tipo: p.tipo })),
  };
}

async function datiComuni() {
  const [A, P, C, M, T, Po] = await Promise.all([carica("amministratori"), carica("partner"), carica("condomini"), carica("incontri"), carica("task"), adm.from("docs").select("id").eq("coll", "posta")]);
  const BY: Record<string, any> = {};
  for (const x of [...A, ...P, ...C]) BY[x.id] = x;
  const byId: Record<string, any> = {};
  for (const m of M) byId[m.id] = m;
  const taskById: Record<string, any> = {};
  for (const t of T) taskById[t.id] = t;
  return { amministratori: A, partner: P, condomini: C, incontri: M, task: T, taskById, BY, byId, mailIdx: indiceMail(A, P), posta: new Set((Po.data || []).map((r: any) => r.id)) };
}

async function sincronizza(filtro: string | null, scadMs: number) {
  const secret = Deno.env.get("GOOGLE_CLIENT_SECRET") || "";
  if (!secret) return { errore: "non_configurato", messaggio: "Manca il segreto GOOGLE_CLIENT_SECRET nelle Edge Functions di Supabase." };
  const cronKey = await segreto();
  let qy = adm.from("google_conn").select("*").order("ultima_sync", { ascending: true, nullsFirst: true });
  if (filtro) qy = qy.eq("email", filtro);
  const { data: conns } = await qy;
  if (!conns?.length) return { ok: true, account: 0 };
  const D = await datiComuni();
  const out: any[] = [];
  for (const c of conns) {
    if (Date.now() > scadMs - 5000) break;
    try {
      const es = await syncUno(c, D, secret, cronKey, scadMs - 4000);
      await adm.from("google_conn").update({ ultima_sync: new Date().toISOString(), esito: es, errore: null }).eq("email", c.email);
      out.push({ email: c.email, ...es });
    } catch (e: any) {
      const msg = String(e?.message || e).slice(0, 300);
      await adm.from("google_conn").update({ ultima_sync: new Date().toISOString(), errore: msg }).eq("email", c.email);
      out.push({ email: c.email, errore: msg });
    }
  }
  return { ok: true, account: out.length, esiti: out };
}

async function utente(req: Request) {
  const auth = req.headers.get("Authorization") || "";
  const sb = createClient(URL_SB, req.headers.get("apikey") || ANON, { global: { headers: { Authorization: auth } } });
  const { data: u } = await sb.auth.getUser();
  if (!u?.user?.email) return null;
  const email = u.user.email.toLowerCase();
  const { data: me } = await adm.from("membri").select("nome,ruolo").eq("email", email).maybeSingle();
  return me ? { email, ...me } : null;
}

// Supabase non mostra pagine HTML dalle funzioni: si torna subito all'app con l'esito
const pagina = (titolo: string, testo: string, ok: boolean) => new Response(null, {
  status: 302,
  headers: { Location: `${APP}/?google=${ok ? "ok" : "errore"}${ok ? "" : "&gmsg=" + encodeURIComponent(titolo + ": " + testo)}#impostazioni`, "Cache-Control": "no-store" },
});

Deno.serve(async (req) => {
  const h = cors(req.headers.get("origin"));
  if (req.method === "OPTIONS") return new Response("ok", { headers: h });
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...h, "Content-Type": "application/json" } });
  const u = new URL(req.url);

  // ritorno da Google dopo il consenso
  if (req.method === "GET") {
    const code = u.searchParams.get("code"), state = u.searchParams.get("state") || "", err = u.searchParams.get("error");
    if (err) return pagina("Collegamento annullato", "Google non ha dato il consenso. Puoi riprovare da Impostazioni → Google.", false);
    if (!code || !state.includes(".")) return pagina("TEKnote", "Niente da fare qui.", false);
    const [p, s] = state.split(".");
    const key = await segreto();
    if (!key || s !== await firma(p, key)) return pagina("Link non valido", "Riprova da Impostazioni → Google.", false);
    let st: any; try { st = JSON.parse(b64uDec(p)); } catch (_) { st = null; }
    if (!st?.e || !st?.x || st.x < Date.now()) return pagina("Link scaduto", "Sono passati più di 15 minuti: riprova da Impostazioni → Google.", false);
    const secret = Deno.env.get("GOOGLE_CLIENT_SECRET") || "";
    if (!secret) return pagina("Configurazione da completare", "Manca il segreto GOOGLE_CLIENT_SECRET in Supabase.", false);
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: CLIENT_ID, client_secret: secret, redirect_uri: REDIRECT, grant_type: "authorization_code" }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.refresh_token) return pagina("Collegamento non riuscito", j.error_description || j.error || "Google non ha restituito l'accesso permanente: riprova.", false);
    const granted = String(j.scope || "").split(" ");
    if (!SCOPES.every((x) => granted.includes(x))) return pagina("Permessi incompleti", "Servono sia la lettura della posta sia il calendario: riprova e lascia entrambe le caselle selezionate.", false);
    let gmail = "";
    try { gmail = (await gJ(j.access_token, "https://gmail.googleapis.com/gmail/v1/users/me/profile")).emailAddress || ""; } catch (_) { /* facoltativo */ }
    const { error } = await adm.from("google_conn").upsert({ email: st.e, google_email: gmail, refresh_token: j.refresh_token, collegato: new Date().toISOString(), errore: null, mail_dopo: null });
    if (error) return pagina("Collegamento non riuscito", "Errore del database: " + error.message, false);
    return pagina("Google collegato", "Posta e calendario sono collegati al gestionale. Torno a TEKnote…", true);
  }

  try {
    const body = await req.json().catch(() => ({}));
    const az = String(body.azione || "");
    if (az === "sync") {
      const k = await segreto();
      if (!k || req.headers.get("x-tkb-servizio") !== k) return json({ errore: "non_autorizzato" }, 403);
      return json(await sincronizza(null, Date.now() + 110000));
    }
    if (az === "diag") {
      // controllo temporaneo: quale passaggio non funziona (nessun segreto nella risposta)
      const tipo = (x: string) => !x ? "vuota" : isJwt(x) ? "jwt" : x.slice(0, 9);
      const r1 = await adm.from("membri").select("email").limit(1);
      const sb = createClient(URL_SB, req.headers.get("apikey") || ANON, { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } });
      const u = await sb.auth.getUser();
      const em = u.data?.user?.email?.toLowerCase() || "";
      const r2 = em ? await adm.from("membri").select("nome").eq("email", em).maybeSingle() : null;
      const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "", SK = chiave("SUPABASE_SECRET_KEYS_X", "SUPABASE_SECRET_KEYS");
      const prova = async (cl: any) => { try { const r = await cl.from("membri").select("email").limit(1); return r.error ? "errore: " + r.error.message : "ok " + (r.data || []).length; } catch (e) { return "eccezione: " + String((e as any)?.message || e); } };
      const varianti = {
        srNormale: SR ? await prova(createClient(URL_SB, SR, { auth: { persistSession: false } })) : "manca", srTipo: tipo(SR),
        skNormale: SK ? await prova(createClient(URL_SB, SK, { auth: { persistSession: false } })) : "manca",
        skSoloApikey: SK ? await prova(clientServizio(URL_SB, SK)) : "manca",
      };
      return json({ varianti, svc: tipo(SVC), anon: tipo(ANON), envSR: !!Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), envSK: !!Deno.env.get("SUPABASE_SECRET_KEYS"),
        membri: r1.error ? "errore: " + r1.error.message : (r1.data || []).length, utente: em ? "ok" : (u.error?.message || "nessuno"), trovato: r2 ? (r2.error ? "errore: " + r2.error.message : !!r2.data) : null });
    }
    const me = await utente(req);
    if (!me) return json({ errore: "non_autenticato" }, 401);
    if (az === "collega") {
      if (!Deno.env.get("GOOGLE_CLIENT_SECRET")) return json({ errore: "non_configurato", messaggio: "Collegamento non ancora configurato: manca il segreto GOOGLE_CLIENT_SECRET in Supabase." }, 503);
      const key = await segreto();
      const p = b64u(new TextEncoder().encode(JSON.stringify({ e: me.email, x: Date.now() + 15 * 60000 })));
      const url = "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
        client_id: CLIENT_ID, redirect_uri: REDIRECT, response_type: "code", access_type: "offline", prompt: "consent",
        include_granted_scopes: "true", scope: SCOPES.join(" "), login_hint: me.email, state: p + "." + await firma(p, key),
      });
      return json({ ok: true, url });
    }
    if (az === "stato") {
      const { data } = await adm.from("google_conn").select("google_email,collegato,ultima_sync,esito,errore").eq("email", me.email).maybeSingle();
      return json({ ok: true, configurato: !!Deno.env.get("GOOGLE_CLIENT_SECRET"), collegato: !!data, google_email: data?.google_email || "", collegato_dal: data?.collegato || null, ultima_sync: data?.ultima_sync || null, esito: data?.esito || null, errore: data?.errore || null });
    }
    if (az === "scollega") {
      const { data } = await adm.from("google_conn").select("refresh_token").eq("email", me.email).maybeSingle();
      if (data?.refresh_token) { try { await fetch("https://oauth2.googleapis.com/revoke?token=" + encodeURIComponent(data.refresh_token), { method: "POST" }); } catch (_) { /* già revocato */ } }
      await adm.from("google_conn").delete().eq("email", me.email);
      await adm.from("docs").delete().eq("coll", "impegni").eq("id", "g-" + me.email);
      return json({ ok: true });
    }
    if (az === "sync_ora") return json(await sincronizza(me.email, Date.now() + 100000));
    return json({ errore: "azione" }, 400);
  } catch (e: any) {
    return json({ errore: "server", messaggio: String(e?.message || e) }, 500);
  }
});
