import { t as tr } from './i18n';
import { concat, getAddress, hashDomain, hashStruct, keccak256, recoverAddress, type EIP1193Provider } from 'viem';
import { shortAddr } from './format';
import { message } from './hl-errors';

/**
 * Dialogue avec MetaMask (EIP-1193) : signataire de l'autorisation de l'agent, comptes connectés à la page et
 * verdict sur le compte exposé. Découpé de hyperliquid.ts (Q-01, 24/11/2026), qui le réexporte.
 */

/**
 * Signataire MetaMask pour l'autorisation de l'agent. viem refuse, avant même de solliciter le portefeuille, le
 * nom de type « HyperliquidTransaction:ApproveAgent » qu'exige Hyperliquid (deux-points interdit par sa
 * validation) : la signature est donc demandée directement à MetaMask (eth_signTypedData_v4), comme le fait
 * l'interface d'Hyperliquid. L'objet a la forme d'un compte viem JSON-RPC, reconnue par le SDK.
 *
 * Audit MetaMask (30/11/2026) : la signature rendue est vérifiée avant d'être remise au SDK — son signataire doit être
 * `owner`. Sinon (portefeuille qui signe avec un autre compte, signature illisible), une erreur est levée et rien ne
 * part vers Hyperliquid (le SDK n'envoie qu'après le retour de signTypedData).
 */
export function metamaskSigner(eth: EIP1193Provider, owner: string) {
  return {
    async signTypedData(args: { domain: unknown; types: unknown; primaryType: string; message: unknown }): Promise<`0x${string}`> {
      // Empreinte calculée avant de solliciter le portefeuille : si elle est incalculable, rien n'est demandé.
      let digest: `0x${string}`;
      try {
        digest = typedDataDigest(args);
      } catch {
        throw new Error(tr('hlMetamask.unverifiableSignature'));
      }
      const json = JSON.stringify(args, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
      const signature = (await eth.request({
        method: 'eth_signTypedData_v4',
        params: [owner as `0x${string}`, json],
      } as never)) as `0x${string}`;
      let signer: string;
      try {
        signer = await recoverAddress({ hash: digest, signature });
      } catch {
        throw new Error(tr('hlMetamask.unverifiableSignature'));
      }
      if (signer.toLowerCase() !== owner.toLowerCase()) {
        throw new Error(tr('hlMetamask.wrongSigner', { signer: shortAddr(signer), owner: shortAddr(owner) }));
      }
      return signature;
    },
    async getAddresses(): Promise<`0x${string}`[]> {
      return [owner as `0x${string}`];
    },
    async getChainId(): Promise<number> {
      return parseInt((await eth.request({ method: 'eth_chainId' })) as string, 16);
    },
  };
}

/**
 * Empreinte EIP-712 (0x1901 ‖ domaine ‖ message) de ce que signe eth_signTypedData_v4 (30/11/2026). hashTypedData de
 * viem refuserait le nom de type « HyperliquidTransaction:ApproveAgent » : ses primitives hashDomain et hashStruct, qui
 * ne valident pas les noms, suivent le même encodage que MetaMask (eth-sig-util). `types.EIP712Domain` doit être fourni
 * (le SDK l'ajoute) : sans lui, l'empreinte n'est pas devinée et une erreur est levée.
 */
export function typedDataDigest(args: { domain: unknown; types: unknown; primaryType: string; message: unknown }): `0x${string}` {
  const types = args.types as Record<string, readonly { name: string; type: string }[]> | null;
  if (!types || !Array.isArray(types.EIP712Domain) || !Array.isArray(types[args.primaryType])) {
    throw new Error('EIP-712 : types incomplets');
  }
  const domainHash = hashDomain({ domain: args.domain as never, types: types as never });
  const structHash = hashStruct({ data: args.message as never, primaryType: args.primaryType as never, types: types as never });
  return keccak256(concat(['0x1901', domainHash, structHash]));
}

type Permission = { parentCapability?: string; caveats?: { type?: string; value?: unknown }[] };

/** Comptes listés dans une permission eth_accounts de MetaMask (caveat restrictReturnedAccounts). */
export function permittedIn(perms: unknown): string[] {
  if (!Array.isArray(perms)) return [];
  const out: string[] = [];
  for (const p of perms as Permission[]) {
    if (p?.parentCapability !== 'eth_accounts') continue;
    for (const c of p.caveats ?? []) {
      if (c?.type !== 'restrictReturnedAccounts' || !Array.isArray(c.value)) continue;
      for (const a of c.value) if (typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a)) out.push(getAddress(a));
    }
  }
  return out;
}

/**
 * Ouvre le choix des comptes de MetaMask (wallet_requestPermissions), pour connecter à la page un compte de plus,
 * et renvoie les comptes autorisés qu'il annonce. Vide si le portefeuille ne le permet pas ; un refus est remonté.
 */
export async function pickAccounts(eth: EIP1193Provider): Promise<string[]> {
  try {
    return permittedIn(await eth.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] } as never));
  } catch (err) {
    if (/User rejected|denied/i.test(message(err))) throw err;
    return [];
  }
}

/**
 * Tous les comptes connectés à la page. MetaMask ne renvoie souvent par eth_accounts que le compte affiché ;
 * la liste complète est dans ses permissions. Le compte affiché vient en premier.
 */
export async function permittedAccounts(eth: EIP1193Provider, extra: string[] = []): Promise<string[]> {
  const shown = ((await eth.request({ method: 'eth_requestAccounts' })) as string[]).map(a => getAddress(a));
  let granted: string[] = [];
  try {
    granted = permittedIn(await eth.request({ method: 'wallet_getPermissions' } as never));
  } catch {
    /* portefeuille sans wallet_getPermissions : le compte affiché seul */
  }
  return [...new Set([...shown, ...extra, ...granted])];
}

/**
 * Audit S-02 (23/11/2026) : verdict sur les comptes que MetaMask expose à la page (`accountsChanged`) au regard du
 * compte suivi. `ok` : pas de compte suivi, ou il est exposé ; `other` : seulement d'autres comptes ; `none` : aucun
 * compte (MetaMask verrouillé, page déconnectée).
 */
export function walletVerdict(accounts: unknown, followed: string | null): 'ok' | 'other' | 'none' {
  if (!followed) return 'ok';
  const list = Array.isArray(accounts) ? accounts.filter((a): a is string => typeof a === 'string').map(a => a.toLowerCase()) : [];
  if (!list.length) return 'none';
  return list.includes(followed.toLowerCase()) ? 'ok' : 'other';
}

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
