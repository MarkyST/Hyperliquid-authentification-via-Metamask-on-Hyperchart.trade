import { afterEach, describe, expect, it, vi } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { setVaultKeyStore } from './agent-vault';
import { Hyperliquid } from './hyperliquid';
import type { HlTwap } from './hl-types';
import * as calc from './trade-calc';
import { beforeLogout, revokeBeforeLogout, setBeforeLogout } from './trade-logout';
import { memoryStorage } from './test-support/fake-socket';
import { OTHER_ADDRESS, OWNER_ADDRESS } from './test-support/typed-signer';

/**
 * Audit du code portefeuille, points de gravité faible (01/12/2026) : annulation d'un TWAP confirmée (B), révocation
 * proposée à la déconnexion et garde par emplacement (C), onglet périmé qui ne réécrit plus la connexion (E). Aucun
 * vrai réseau ni vraie signature : fetch est coupé, les clés sont des valeurs d'essai.
 */

const SLOT = 'strate:hyperliquid';
const OWNER = OWNER_ADDRESS;
const KEY = `0x${'ab'.repeat(32)}` as const;
const AGENT = privateKeyToAccount(KEY).address;
const OTHER_AGENT = privateKeyToAccount(`0x${'cd'.repeat(32)}`).address;
const DAY = 86_400_000;
const STALE = 'Ce compte a été modifié dans un autre onglet : recharge la page pour reprendre.';

/** Coffre indisponible : une clé en clair est gardée en mémoire (jamais réécrite en clair). */
function noVault(): void {
  setVaultKeyStore(null);
  vi.stubGlobal('indexedDB', undefined);
}

/** Réseau coupé : chaque lecture du compte échoue (l'erreur est affichée par la carte, sans conséquence ici). */
function offline(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('réseau coupé (essai)');
    }),
  );
}

/** Fenêtre factice qui reçoit les événements `storage` (émis, dans un navigateur, par les AUTRES onglets). */
function fakeWindow() {
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  return {
    storage: (key: string | null, newValue: string | null) => win.dispatchEvent(Object.assign(new Event('storage'), { key, newValue })),
  };
}

const saved = (hl: Hyperliquid) => (hl as unknown as { saved: Record<string, unknown> }).saved;

afterEach(() => {
  setVaultKeyStore(null);
  setBeforeLogout(null);
  vi.unstubAllGlobals();
});

// ───────────── B. Annulation d'un TWAP ─────────────

describe('B · annuler un TWAP passe par une confirmation', () => {
  const twap = (o: Partial<HlTwap> = {}): HlTwap => ({
    id: 42,
    coin: 'ETH',
    buy: false,
    size: 2,
    executed: 0.5,
    minutes: 30,
    endsAt: Date.UTC(2026, 11, 1, 15, 30),
    reduceOnly: false,
    randomize: false,
    ...o,
  });

  it('nomme l’actif (titre et première ligne), le sens, l’exécuté sur le total et la fin prévue', () => {
    const c = calc.twapCancelConfirmation(twap());
    expect(c.title).toBe('Annuler le TWAP n° 42 sur ETH');
    expect(c.rows[0]).toEqual(['Actif', 'ETH']);
    const rows = Object.fromEntries(c.rows);
    expect(rows['Sens']).toBe('Vente / Short');
    expect(rows['Exécuté']).toMatch(/0,5.* sur 2/);
    expect(rows['Fin prévue']).toBeTruthy();
    expect(c.ok).toBe('Annuler le TWAP');
    expect(c.tone).toBe('flat');
  });

  it('avertissement seulement pour un TWAP « réduire seulement »', () => {
    expect(calc.twapCancelConfirmation(twap()).warn).toBe('');
    expect(calc.twapCancelConfirmation(twap({ reduceOnly: true })).warn).toBe(
      'Ce TWAP réduisait ta position : l’annuler la laisse ouverte pour le reste.',
    );
  });

  it('TWAP introuvable dans l’état du compte : null (rien ne part)', () => {
    const s = { address: OWNER, twapsUser: OWNER, twaps: [twap()] };
    expect(calc.twapToCancel(s, 42, 'ETH')).toEqual(twap());
    expect(calc.twapToCancel(s, 43, 'ETH')).toBeNull();
    expect(calc.twapToCancel(s, 42, 'BTC')).toBeNull();
    // Liste d'un autre compte (pas encore relue après un changement de compte), ou aucun compte suivi.
    expect(calc.twapToCancel({ ...s, twapsUser: OTHER_ADDRESS }, 42, 'ETH')).toBeNull();
    expect(calc.twapToCancel({ ...s, address: null, twapsUser: null }, 42, 'ETH')).toBeNull();
    expect(calc.twapToCancel({ ...s, twaps: undefined }, 42, 'ETH')).toBeNull();
  });
});

// ───────────── C. Déconnexion et garde par emplacement ─────────────

describe('C · révocation proposée avant la déconnexion volontaire', () => {
  type Agent = { name: string; revoke: () => Promise<boolean> };
  const agent = (name: string, ok = true) => ({ name, revoke: vi.fn(async () => ok) });

  /** Réponses successives de l'utilisateur, et journal des fenêtres ouvertes. */
  function answers(...replies: boolean[]) {
    const log: string[] = [];
    const ask = vi.fn(async (kind: 'revoke' | 'anyway', a: Agent) => {
      log.push(`${kind}:${a.name}`);
      return replies.shift() ?? false;
    });
    return { ask, log };
  }

  it('aucun agent : vrai, sans fenêtre', async () => {
    const { ask } = answers();
    await expect(revokeBeforeLogout([], ask)).resolves.toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it('agent, l’utilisateur accepte : révocation, puis vrai', async () => {
    const a = agent('C1');
    const { ask, log } = answers(true);
    await expect(revokeBeforeLogout([a], ask)).resolves.toBe(true);
    expect(a.revoke).toHaveBeenCalledTimes(1);
    expect(log).toEqual(['revoke:C1']);
  });

  it('refuse, puis « se déconnecter quand même » : vrai, sans révocation', async () => {
    const a = agent('C1');
    const { ask, log } = answers(false, true);
    await expect(revokeBeforeLogout([a], ask)).resolves.toBe(true);
    expect(a.revoke).not.toHaveBeenCalled();
    expect(log).toEqual(['revoke:C1', 'anyway:C1']);
  });

  it('refuse deux fois : faux (déconnexion abandonnée)', async () => {
    const a = agent('C1');
    const { ask } = answers(false, false);
    await expect(revokeBeforeLogout([a], ask)).resolves.toBe(false);
    expect(a.revoke).not.toHaveBeenCalled();
  });

  it('révocation échouée : seconde fenêtre ; refusée, faux', async () => {
    const a = agent('C1', false);
    const { ask, log } = answers(true, false);
    await expect(revokeBeforeLogout([a], ask)).resolves.toBe(false);
    expect(a.revoke).toHaveBeenCalledTimes(1);
    expect(log).toEqual(['revoke:C1', 'anyway:C1']);
  });

  it('deux comptes avec agent : traités l’un après l’autre ; l’abandon sur le second arrête là', async () => {
    const a = agent('C1');
    const b = agent('C2');
    const { ask, log } = answers(true, false, false);
    await expect(revokeBeforeLogout([a, b], ask)).resolves.toBe(false);
    expect(log).toEqual(['revoke:C1', 'revoke:C2', 'anyway:C2']);
    expect(a.revoke).toHaveBeenCalledTimes(1);
    expect(b.revoke).not.toHaveBeenCalled();
  });

  it('module de trading non chargé : la déconnexion continue sans fenêtre ; chargé : sa vérification décide', async () => {
    await expect(beforeLogout()).resolves.toBe(true);
    setBeforeLogout(async () => false);
    await expect(beforeLogout()).resolves.toBe(false);
  });

  it('fenêtres : date de fin de l’agent, boutons « Révoquer et se déconnecter » et « Se déconnecter quand même »', () => {
    const until = Date.UTC(2026, 11, 8, 12);
    const first = calc.logoutRevokeConfirmation(until);
    expect(first.ok).toBe('Révoquer et se déconnecter');
    expect(first.warn).toMatch(/^Agent de trading encore autorisé jusqu’au 8 décembre 2026 : le révoquer avant de te déconnecter \?/);
    const second = calc.logoutAnywayConfirmation(until);
    expect(second.ok).toBe('Se déconnecter quand même');
    expect(second.warn).toContain('jusqu’au 8 décembre 2026');
    expect(second.warn).toContain('sa clé est effacée de ce navigateur');
    expect(calc.logoutRevokeConfirmation(null).warn).toContain('sans échéance connue');
  });
});

describe('C · garde par emplacement : un autre compte ne remplace pas un compte qui a un agent', () => {
  it('agent connu (sans clé ici) : refus, rien n’est changé ; accepté après « Oublier »', async () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    offline();
    const before = JSON.stringify({ address: OWNER, agentAddress: AGENT, agentFor: OWNER, agentUntil: Date.now() + DAY });
    storage.setItem(SLOT, before);
    const hl = new Hyperliquid(() => {});
    await hl.whenKeyReady();
    await expect(hl.watchAddress(OTHER_ADDRESS)).rejects.toThrow(/^Oublie d’abord le compte 0x.*\(son agent de trading sera révoqué\)\.$/);
    expect(hl.state.address).toBe(OWNER);
    expect(JSON.parse(storage.getItem(SLOT)!)).toMatchObject({ address: OWNER, agentAddress: AGENT });
    // Même compte : accepté.
    await hl.watchAddress(OWNER);
    expect(saved(hl).agentAddress).toBe(AGENT);
    await hl.forget();
    await hl.watchAddress(OTHER_ADDRESS);
    expect(hl.state.address).toBe(OTHER_ADDRESS);
  });

  it('clé d’agent chargée : refus aussi', async () => {
    noVault();
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    offline();
    storage.setItem(SLOT, JSON.stringify({ address: OWNER, agentKey: KEY, agentFor: OWNER, agentUntil: Date.now() + DAY }));
    const hl = new Hyperliquid(() => {});
    await hl.whenKeyReady();
    await expect(hl.watchAddress(OTHER_ADDRESS)).rejects.toThrow(/Oublie d’abord le compte/);
    expect(saved(hl).agentKey).toBe(KEY);
  });

  it('aucun agent : un autre compte remplace le compte suivi (comportement inchangé)', async () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    offline();
    storage.setItem(SLOT, JSON.stringify({ address: OWNER }));
    const hl = new Hyperliquid(() => {});
    await hl.whenKeyReady();
    await hl.watchAddress(OTHER_ADDRESS);
    expect(hl.state.address).toBe(OTHER_ADDRESS);
    expect(JSON.parse(storage.getItem(SLOT)!).address).toBe(OTHER_ADDRESS);
  });
});

// ───────────── E. Deux onglets ─────────────

describe('E · un onglet périmé ne réécrit plus la connexion', () => {
  /** Onglet avec trading activé (clé gardée en mémoire, coffre indisponible), et sa fenêtre. */
  async function tradingTab() {
    noVault();
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    offline();
    const win = fakeWindow();
    storage.setItem(SLOT, JSON.stringify({ address: OWNER, agentKey: KEY, agentFor: OWNER, agentUntil: Date.now() + DAY }));
    const hl = new Hyperliquid(() => {});
    await hl.whenKeyReady();
    await vi.waitFor(() => expect(hl.state.trading).toBe(true));
    return { hl, storage, win };
  }

  /** Périmé : trading coupé, clé oubliée, remarque affichée, envoi refusé, rien n'est réécrit. */
  async function expectStale(hl: Hyperliquid, storage: Storage, value: string | null) {
    expect(hl.isStale).toBe(true);
    expect(hl.state.trading).toBe(false);
    expect(hl.state.keyNote).toBe(STALE);
    expect(saved(hl).agentKey).toBeUndefined();
    await expect(hl.limit('BTC', true, 0.001, 90_000)).rejects.toThrow(STALE);
    await expect(hl.enableTrading()).rejects.toThrow(STALE);
    await expect(hl.watchAddress(OTHER_ADDRESS)).rejects.toThrow(STALE);
    // « Oublier » ici n'efface que la mémoire de cet onglet : la connexion de l'autre onglet reste intacte.
    await hl.forget();
    expect(storage.getItem(SLOT)).toBe(value);
    expect(hl.state.keyNote).toBe(STALE);
  }

  it('autre agent autorisé dans un autre onglet : périmé', async () => {
    const { hl, storage, win } = await tradingTab();
    const other = JSON.stringify({ address: OWNER, agentAddress: OTHER_AGENT, agentFor: OWNER, agentUntil: Date.now() + 7 * DAY });
    storage.setItem(SLOT, other);
    win.storage(SLOT, other);
    await expectStale(hl, storage, other);
  });

  it('autre compte suivi dans un autre onglet : périmé', async () => {
    const { hl, storage, win } = await tradingTab();
    const other = JSON.stringify({ address: OTHER_ADDRESS });
    storage.setItem(SLOT, other);
    win.storage(SLOT, other);
    await expectStale(hl, storage, other);
  });

  it('connexion supprimée (compte oublié dans un autre onglet) : périmé', async () => {
    const { hl, storage, win } = await tradingTab();
    storage.removeItem(SLOT);
    win.storage(SLOT, null);
    await expectStale(hl, storage, null);
  });

  it('agent révoqué dans un autre onglet (compte gardé, agent retiré) : périmé', async () => {
    const { hl, storage, win } = await tradingTab();
    const other = JSON.stringify({ address: OWNER });
    storage.setItem(SLOT, other);
    win.storage(SLOT, other);
    await expectStale(hl, storage, other);
  });

  it('simple changement d’échéance : ignoré', async () => {
    const { hl, storage, win } = await tradingTab();
    const other = JSON.stringify({ address: OWNER, agentAddress: AGENT, agentFor: OWNER, agentUntil: Date.now() + 5 * DAY });
    storage.setItem(SLOT, other);
    win.storage(SLOT, other);
    expect(hl.isStale).toBe(false);
    expect(hl.state.trading).toBe(true);
    expect(saved(hl).agentKey).toBe(KEY);
  });

  it('clé d’un autre emplacement ou suffixe de celui-ci : ignorés', async () => {
    const { hl, win } = await tradingTab();
    win.storage(`${SLOT}:intents`, null);
    win.storage(`${SLOT}:twap-unsure`, JSON.stringify({ address: OTHER_ADDRESS }));
    win.storage('strate:hyperliquid-2', JSON.stringify({ address: OTHER_ADDRESS, agentAddress: OTHER_AGENT }));
    win.storage('strate:autre', null);
    expect(hl.isStale).toBe(false);
    expect(hl.state.trading).toBe(true);
  });
});
