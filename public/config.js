// Collegamento al database Supabase.
// Copia qui i due valori da Supabase → Project Settings → API (vedi README, passo 3).
// La "anon public key" è pensata per stare nel browser: i dati sono protetti dalle regole del database.
window.TEKNE_CONFIG = {
  supabaseUrl: "https://INSERISCI-IL-TUO-PROGETTO.supabase.co",
  supabaseAnonKey: "INSERISCI-LA-ANON-PUBLIC-KEY"
};
