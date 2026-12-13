/**
 * Regole su quando chiedere di nuovo l'accesso. Senza dipendenze, così si possono provare nei test.
 *
 * - Dispositivo normale: dopo IDLE_MINUTES senza usare l'app si esce (password + codice).
 * - Dispositivo ricordato: la sessione resta aperta per TRUST_DAYS dall'ultimo accesso completo. Se è attivo lo
 *   sblocco rapido (Face ID / impronta), dopo IDLE_MINUTES l'app si blocca e si riapre col dito o col viso.
 */
export const IDLE_MINUTES = 30;
export const TRUST_DAYS = 30;
const IDLE_MS = IDLE_MINUTES * 60_000;
export const TRUST_MS = TRUST_DAYS * 86_400_000;

export type DeviceTrust = { trustedUntil: number | null; quickUnlock: boolean };
export type Resume = "continue" | "unlock" | "signout";

/** Cosa fare quando l'app torna in primo piano o si riapre. */
export function onResume(now: number, lastActive: number | null, dev: DeviceTrust): Resume {
  if (dev.trustedUntil !== null) {
    if (now > dev.trustedUntil) return "signout";
    const idle = lastActive !== null && now - lastActive > IDLE_MS;
    return idle && dev.quickUnlock ? "unlock" : "continue";
  }
  return lastActive !== null && now - lastActive > IDLE_MS ? "signout" : "continue";
}

/**
 * Perché l'ultima volta si è usciti, per spiegarlo sulla schermata di accesso:
 * - idle: dispositivo non ricordato, 30 minuti senza usare l'app;
 * - expired: dispositivo ricordato, passati i 30 giorni dall'ultimo accesso completo;
 * - server: la sessione è stata chiusa su Supabase senza che Yrols lo chiedesse (per esempio "Esci" in un'altra app
 *   che usa lo stesso account e lo stesso progetto, perché di serie supabase-js esce da tutti i dispositivi);
 * - user: uscita scelta dall'utente (nessun messaggio).
 */
export type ExitReason = "idle" | "expired" | "server" | "user";
export type LastExit = { reason: ExitReason; at: number };

/** Il motivo di un'uscita decisa da onResume. */
export function resumeExitReason(dev: DeviceTrust): ExitReason {
  return dev.trustedUntil !== null ? "expired" : "idle";
}

const fmt = (t: number) =>
  new Date(t).toLocaleString("it-IT", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" });

/** Messaggio per la schermata di accesso, o null se non c'è niente da spiegare. */
export function exitMessage(e: LastExit | null): string | null {
  if (!e) return null;
  const quando = fmt(e.at);
  switch (e.reason) {
    case "idle": return `Sei uscito il ${quando} dopo ${IDLE_MINUTES} minuti senza usare l'app: questo dispositivo non era ricordato.`;
    case "expired": return `Il ${quando} sono finiti i ${TRUST_DAYS} giorni di questo dispositivo ricordato: serve di nuovo password e codice.`;
    case "server": return `Il ${quando} la sessione è stata chiusa da Supabase, non da Yrols. Di solito succede con "Esci" in un'altra app con lo stesso account, o con "Esci ovunque".`;
    default: return null;
  }
}
