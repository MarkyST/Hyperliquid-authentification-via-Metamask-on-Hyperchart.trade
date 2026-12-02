/**
 * Déconnexion volontaire et agents de trading encore autorisés (audit MetaMask, 01/12/2026).
 *
 * La déconnexion efface la clé de l'agent de ce navigateur (`sync.ts`, `forgetTrading`) sans le révoquer chez
 * Hyperliquid : il y resterait autorisé jusqu'à son échéance. Révoquer demande une signature MetaMask, donc un
 * utilisateur présent : seule la déconnexion depuis le menu Compte de l'application (`ui/top-menus.ts`) la propose.
 *
 * Ce module ne dépend de rien : `top-menus.ts` (chargé au démarrage) l'importe sans entraîner le module de trading.
 * `trade-ui.ts`, s'il est chargé, y enregistre sa vérification (`setBeforeLogout`) ; sinon la déconnexion se déroule
 * sans fenêtre.
 */

/** Agent encore autorisé d'un compte suivi, tel que la déconnexion le traite. */
export interface LogoutAgent {
  /**
   * Révocation (une signature MetaMask), avec son compte rendu à l'écran ; vrai si elle a abouti. Ne lève pas : un
   * échec rend faux.
   */
  revoke(): Promise<boolean>;
}

/**
 * Les deux fenêtres : `'revoke'` (« le révoquer avant de te déconnecter ? ») et `'anyway'` (« se déconnecter sans
 * révoquer ? »). Vrai si l'utilisateur accepte.
 */
export type LogoutAsk<A extends LogoutAgent> = (kind: 'revoke' | 'anyway', agent: A) => Promise<boolean>;

/**
 * Traite les agents l'un après l'autre : révocation proposée ; refusée ou échouée, seconde fenêtre « se déconnecter
 * quand même ». Rend vrai si la déconnexion peut continuer, faux si l'utilisateur l'abandonne (rien n'est effacé :
 * l'appelant ne déconnecte pas). Fonction pure, testée sans interface.
 */
export async function revokeBeforeLogout<A extends LogoutAgent>(agents: readonly A[], ask: LogoutAsk<A>): Promise<boolean> {
  for (const agent of agents) {
    if ((await ask('revoke', agent)) && (await agent.revoke())) continue;
    if (!(await ask('anyway', agent))) return false;
  }
  return true;
}

/** Vérification enregistrée par le module de trading (null : pas chargé). */
let hook: (() => Promise<boolean>) | null = null;

/** Appelé par `trade-ui.ts` (`setupTrading`). */
export function setBeforeLogout(fn: (() => Promise<boolean>) | null): void {
  hook = fn;
}

/**
 * Avant la déconnexion volontaire : vrai pour continuer, faux pour l'abandonner. Module de trading non chargé : vrai,
 * sans fenêtre.
 */
export function beforeLogout(): Promise<boolean> {
  return hook ? hook() : Promise.resolve(true);
}

/** Auditeurs prévenus lorsque la session expire (401) ou que le trading doit être neutralisé en mémoire (AUD-F-04). */
const logoutListeners = new Set<() => void>();

/** Enregistre un rappel déclenché pour neutraliser les agents Hyperliquid en mémoire. */
export function onTradingLogout(fn: () => void): () => void {
  logoutListeners.add(fn);
  return () => logoutListeners.delete(fn);
}

/** Préviens les instances actives de neutraliser immédiatement leurs agents en mémoire. */
export function notifyTradingLogout(): void {
  for (const fn of logoutListeners) fn();
}
