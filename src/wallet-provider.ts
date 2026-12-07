// Portefeuille du navigateur (EIP-6963, repli window.ethereum) et liens MetaMask Mobile, sans dépendance d'exécution :
// le bouton « Connecter MetaMask » (metamask-help.ts, importé par ui/views.ts) est chargé au démarrage, et ne doit pas
// tirer viem ni le SDK Hyperliquid (audit H-05 du 06/12/2026). hl-metamask.ts réexporte ces noms.
import type { EIP1193Provider } from 'viem';
import { t as tr } from './i18n';

/** Fournisseur EIP-1193 tel que l'app l'utilise : requêtes, et événements de compte s'il les propose. */
export type WalletProvider = EIP1193Provider & { on?: (event: string, cb: (accounts: string[]) => void) => void };

/** Message unique quand aucun portefeuille n'est trouvé (MAJ-0030). Texte brut, jamais du HTML. */
export const noWallet = (): string => tr('hlMetamask.noWallet');

/** Vrai sur smartphone/tablette iOS ou Android (où aucune extension MetaMask n'est injectée hors navigateur intégré). */
export function isMobileWalletEnv(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
}

/** Lien universel ouvrant l'application courante dans le navigateur intégré de MetaMask Mobile. */
export function metamaskDeepLink(
  host = typeof location !== 'undefined' ? `${location.host}${location.pathname}` : 'app.hyperchart.trade/',
): string {
  return `https://metamask.app.link/dapp/${host.replace(/^https?:\/\//, '')}`;
}

// ───────────── Détection du portefeuille (EIP-6963, MAJ-0030) ─────────────
// Avec plusieurs portefeuilles (Rabby, Phantom, Coinbase…), window.ethereum peut appartenir à un autre que MetaMask, et
// MetaMask peut ne s'annoncer que par EIP-6963. Les annonces sont gardées par objet `window` : une fenêtre remplacée
// (tests) repart d'un registre vide. Rien des annonces n'est affiché (ni nom ni icône).

/** rdns de MetaMask, par ordre de préférence. */
const METAMASK_RDNS = ['io.metamask', 'io.metamask.flask'];
/** Drapeaux des portefeuilles qui se déclarent aussi `isMetaMask`. */
const RIVAL_FLAGS = ['isRabby', 'isPhantom', 'isCoinbaseWallet', 'isBraveWallet', 'isTrust', 'isOkxWallet', 'isZerion'];

type Announced = { rdns: string; provider: WalletProvider };
type Registry = { byUuid: Map<string, Announced>; waiters: Set<() => void> };
type EventWindow = { addEventListener: (type: string, cb: (e: Event) => void) => void; dispatchEvent: (e: Event) => boolean };

const registries = new WeakMap<object, Registry>();

/** Objet utilisable comme fournisseur EIP-1193 (méthode `request`). */
function usable(p: unknown): p is WalletProvider {
  return typeof p === 'object' && p !== null && typeof (p as { request?: unknown }).request === 'function';
}

/** La fenêtre courante, ou undefined hors navigateur (SSR, tests sans fenêtre). */
function currentWindow(): { ethereum?: unknown } | undefined {
  const w = (globalThis as { window?: unknown }).window;
  return typeof w === 'object' && w !== null ? (w as { ethereum?: unknown }) : undefined;
}

/** La fenêtre courante si elle sait écouter et émettre des événements ; sinon undefined (repli sur window.ethereum). */
function eventWindow(): EventWindow | undefined {
  const w = currentWindow() as unknown as Partial<EventWindow> | undefined;
  if (!w || typeof Event !== 'function') return undefined;
  return typeof w.addEventListener === 'function' && typeof w.dispatchEvent === 'function' ? (w as EventWindow) : undefined;
}

/** Registre des annonces de cette fenêtre, créé (avec son écoute) au premier appel. */
function registry(w: EventWindow): Registry {
  const known = registries.get(w);
  if (known) return known;
  const reg: Registry = { byUuid: new Map(), waiters: new Set() };
  registries.set(w, reg);
  w.addEventListener('eip6963:announceProvider', e => {
    const detail = (e as Event & { detail?: unknown }).detail as
      { info?: { uuid?: unknown; rdns?: unknown }; provider?: unknown } | null | undefined;
    const uuid = detail?.info?.uuid;
    const rdns = detail?.info?.rdns;
    const p = detail?.provider;
    if (typeof uuid !== 'string' || uuid === '' || typeof rdns !== 'string' || !usable(p)) return;
    // Même uuid : la première annonce valide reste (une annonce tardive ne remplace pas un fournisseur connu).
    if (reg.byUuid.has(uuid)) return;
    reg.byUuid.set(uuid, { rdns, provider: p });
    for (const wake of [...reg.waiters]) wake();
  });
  return reg;
}

/** Écoute les annonces de la fenêtre courante (une fois par fenêtre), puis demande aux portefeuilles de s'annoncer. */
function discoverWallets(): void {
  const w = eventWindow();
  if (!w) return;
  registry(w);
  try {
    w.dispatchEvent(new Event('eip6963:requestProvider'));
  } catch {
    /* fenêtre partielle : repli sur window.ethereum */
  }
}

/**
 * Portefeuille à utiliser, dans cet ordre : (1) MetaMask annoncé par EIP-6963 (`io.metamask`, puis Flask) ; (2) dans
 * `window.ethereum.providers`, le premier `isMetaMask` sans drapeau d'un concurrent ; (3) le premier autre portefeuille
 * annoncé par EIP-6963 ; (4) `window.ethereum`. Chaque rang exige une méthode `request`.
 */
export function provider(): WalletProvider | undefined {
  const win = currentWindow();
  if (!win) return undefined;
  const w = eventWindow();
  if (w && !registries.has(w)) discoverWallets();
  const announced = w ? [...(registries.get(w)?.byUuid.values() ?? [])] : [];
  for (const rdns of METAMASK_RDNS) {
    const hit = announced.find(a => a.rdns === rdns);
    if (hit) return hit.provider;
  }
  const injected = win.ethereum;
  const list: unknown = typeof injected === 'object' && injected !== null ? (injected as { providers?: unknown }).providers : undefined;
  if (Array.isArray(list)) {
    const mm: unknown = (list as unknown[]).find(
      p => usable(p) && (p as Record<string, unknown>).isMetaMask === true && !RIVAL_FLAGS.some(f => (p as Record<string, unknown>)[f]),
    );
    if (usable(mm)) return mm;
  }
  const first = announced[0];
  if (first) return first.provider;
  return usable(injected) ? injected : undefined;
}

/**
 * Relance au clic (MAJ-0030) : rend tout de suite le portefeuille s'il est connu ; sinon redemande les annonces et attend
 * au plus `ms` millisecondes, en rendant le premier portefeuille trouvé. undefined s'il n'y en a toujours pas.
 */
export function waitProvider(ms = 250): Promise<WalletProvider | undefined> {
  const now = provider();
  if (now || !currentWindow()) return Promise.resolve(now);
  return new Promise(resolve => {
    const w = eventWindow();
    const reg = w ? registry(w) : undefined;
    let done = false;
    const finish = (p: WalletProvider | undefined): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reg?.waiters.delete(wake);
      resolve(p);
    };
    const wake = (): void => {
      const p = provider();
      if (p) finish(p);
    };
    const timer = setTimeout(() => finish(provider()), ms);
    reg?.waiters.add(wake);
    discoverWallets();
    wake();
  });
}

// Dès le chargement : écoute des annonces et première demande (sans effet hors navigateur).
discoverWallets();
