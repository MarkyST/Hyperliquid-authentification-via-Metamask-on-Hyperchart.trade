import { afterEach, describe, expect, it, vi } from 'vitest';
import { setVaultKeyStore } from './agent-vault';
import { noWallet } from './hl-metamask';
import { Hyperliquid } from './hyperliquid';
import { memoryStorage } from './test-support/fake-socket';
import { OWNER_ADDRESS, OWNER_KEY, signTypedJson } from './test-support/typed-signer';

/**
 * MAJ-0030 : relance au clic de connect() et enableTrading() (portefeuille annoncé en retard), message d'aide, et
 * écouteurs S-02 liés au portefeuille réellement utilisé. Réseau et MetaMask simulés ; aucune vraie signature.
 */

// Audit MetaMask (30/11/2026) : la signature est vérifiée par l'app ; le faux MetaMask signe vraiment avec la clé d'essai du compte.
const OWNER = OWNER_ADDRESS;
const OTHER = '0x2222222222222222222222222222222222222222';
const OK = { status: 'ok', response: { type: 'default' } };

type Body = { type?: string; action?: { type: string } } & Record<string, unknown>;

function net(h: { info?: (b: Body) => unknown; exchange?: (b: Body) => unknown }) {
  const calls: { endpoint: string; body: Body }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Body;
      const endpoint = String(url).endsWith('/exchange') ? 'exchange' : 'info';
      calls.push({ endpoint, body });
      const out = (endpoint === 'exchange' ? h.exchange : h.info)?.(body);
      if (out === undefined) throw new Error('réseau coupé (essai)');
      return new Response(JSON.stringify(out), { headers: { 'Content-Type': 'application/json' } });
    }),
  );
  return calls;
}

/** Portefeuille simulé avec ses événements ; `methods` garde les requêtes reçues. */
function fakeWallet(flags: Record<string, unknown> = {}) {
  const handlers = new Map<string, ((x: unknown) => void)[]>();
  const methods: string[] = [];
  const eth = {
    ...flags,
    request: async ({ method, params }: { method: string; params?: unknown[] }) => {
      methods.push(method);
      if (method === 'eth_requestAccounts') return [OWNER];
      if (method === 'wallet_getPermissions' || method === 'wallet_requestPermissions') return [];
      if (method === 'eth_chainId') return '0xa4b1';
      if (method === 'eth_signTypedData_v4') return signTypedJson(OWNER_KEY, params![1] as string);
      throw new Error(method);
    },
    on: (event: string, cb: (x: unknown) => void) => handlers.set(event, [...(handlers.get(event) ?? []), cb]),
  };
  return { eth, methods, handlers, fire: (event: string, x?: unknown) => handlers.get(event)?.forEach(cb => cb(x)) };
}

/** Fenêtre simulée (cible d'événements) ; `requests` compte les demandes d'annonce. */
function browser(ethereum?: unknown) {
  const w = Object.assign(new EventTarget(), { ethereum });
  const requests = { count: 0 };
  w.addEventListener('eip6963:requestProvider', () => {
    requests.count++;
  });
  vi.stubGlobal('window', w);
  return { w, requests };
}

function announce(w: EventTarget, uuid: string, rdns: string, p: unknown): void {
  w.dispatchEvent(
    new CustomEvent('eip6963:announceProvider', { detail: { info: { uuid, rdns, name: rdns, icon: 'data:,' }, provider: p } }),
  );
}

/** Compte neuf, sans coffre, réseau simulé. */
function account() {
  setVaultKeyStore(null);
  vi.stubGlobal('indexedDB', undefined);
  vi.stubGlobal('localStorage', memoryStorage());
  const calls = net({ exchange: () => OK, info: b => (b.type === 'extraAgents' ? [] : undefined) });
  return { hl: new Hyperliquid(() => {}), calls };
}

afterEach(() => {
  setVaultKeyStore(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('relance au clic', () => {
  it('connect : MetaMask annoncé 100 ms après le clic est utilisé et écouté', async () => {
    const mm = fakeWallet({ isMetaMask: true });
    const { w } = browser();
    const { hl } = account();
    setTimeout(() => announce(w, 'u-mm', 'io.metamask', mm.eth), 100);
    await hl.connect();
    expect(hl.state.address).toBe(OWNER);
    expect(mm.methods).toContain('eth_requestAccounts');
    expect(mm.handlers.has('accountsChanged')).toBe(true);
    expect(mm.handlers.has('disconnect')).toBe(true);
  });

  it('enableTrading : MetaMask annoncé en retard signe, puis ses événements S-02 comptent', async () => {
    const mm = fakeWallet({ isMetaMask: true });
    const { w } = browser();
    const { hl, calls } = account();
    setTimeout(() => announce(w, 'u-mm', 'io.metamask', mm.eth), 100);
    await hl.enableTrading();
    expect(mm.methods).toContain('eth_signTypedData_v4');
    expect(calls.some(c => c.endpoint === 'exchange' && c.body.action?.type === 'approveAgent')).toBe(true);
    expect(hl.state.address).toBe(OWNER);
    mm.fire('accountsChanged', [OTHER]);
    expect(hl.walletMismatch).toBe(true);
  });

  it('aucun portefeuille : connect et enableTrading échouent après l’attente, avec le message d’aide, sans envoi', async () => {
    browser();
    const { hl, calls } = account();
    const t0 = Date.now();
    await expect(hl.connect()).rejects.toThrow(noWallet());
    expect(Date.now() - t0).toBeGreaterThanOrEqual(200);
    await expect(hl.enableTrading()).rejects.toThrow(noWallet());
    expect(calls.filter(c => c.endpoint === 'exchange')).toHaveLength(0);
  });

  it('portefeuille déjà présent : aucune nouvelle demande d’annonce', async () => {
    const mm = fakeWallet({ isMetaMask: true });
    const { requests } = browser(mm.eth);
    const { hl } = account();
    expect(requests.count).toBe(1);
    await hl.connect();
    expect(requests.count).toBe(1);
    expect(hl.state.address).toBe(OWNER);
  });

  it('revokeAgent sans portefeuille : message d’aide immédiat', async () => {
    browser();
    const { hl } = account();
    await expect(hl.revokeAgent()).rejects.toThrow(noWallet());
  });
});

describe('écouteurs du portefeuille choisi (S-02)', () => {
  it('changement de portefeuille : l’ancien est ignoré, le nouveau n’est écouté qu’une fois et gèle comme attendu', async () => {
    const rabby = fakeWallet({ isMetaMask: true, isRabby: true });
    const mm = fakeWallet({ isMetaMask: true });
    const { w } = browser(rabby.eth);
    const { hl } = account();
    expect(rabby.handlers.has('accountsChanged')).toBe(true);
    announce(w, 'u-mm', 'io.metamask', mm.eth);
    await hl.connect();
    await hl.connect();
    expect(mm.handlers.get('accountsChanged')).toHaveLength(1);
    expect(mm.handlers.get('disconnect')).toHaveLength(1);
    rabby.fire('accountsChanged', [OTHER]);
    expect(hl.walletMismatch).toBe(false);
    mm.fire('accountsChanged', [OTHER]);
    expect(hl.walletMismatch).toBe(true);
    rabby.fire('accountsChanged', [OWNER]);
    expect(hl.walletMismatch).toBe(true);
  });
});
