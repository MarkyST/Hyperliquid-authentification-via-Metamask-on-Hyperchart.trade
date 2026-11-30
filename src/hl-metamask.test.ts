import { ExchangeClient } from '@nktkas/hyperliquid';
import { hashTypedData } from 'viem';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { message } from './hl-errors';
import { metamaskSigner, noWallet, provider, typedDataDigest, waitProvider } from './hl-metamask';
import { digestOfJson, OTHER_KEY, OWNER_ADDRESS, OWNER_KEY, signTypedJson } from './test-support/typed-signer';

/**
 * MAJ-0030 : détection du portefeuille (EIP-6963, plusieurs portefeuilles injectés, repli window.ethereum) et relance
 * courte. La fenêtre est simulée par une vraie cible d'événements de Node ; aucun réseau.
 */

type Fake = { request: () => Promise<unknown> } & Record<string, unknown>;

/** Portefeuille EIP-1193 simulé, avec ses drapeaux (`isMetaMask`, `isRabby`…). */
function wallet(flags: Record<string, unknown> = {}): Fake {
  return { request: async () => null, ...flags };
}

/** Fenêtre de navigateur simulée ; `requests` compte les demandes d'annonce reçues. */
function browser(ethereum?: unknown) {
  const w = Object.assign(new EventTarget(), { ethereum });
  const requests = { count: 0 };
  w.addEventListener('eip6963:requestProvider', () => {
    requests.count++;
  });
  vi.stubGlobal('window', w);
  return { w, requests };
}

/** Annonce EIP-6963 envoyée tout de suite. */
function announce(w: EventTarget, uuid: unknown, rdns: unknown, p: unknown): void {
  w.dispatchEvent(
    new CustomEvent('eip6963:announceProvider', { detail: { info: { uuid, rdns, name: String(rdns), icon: 'data:,' }, provider: p } }),
  );
}

/** Portefeuille qui s'annonce à chaque demande, comme une extension. */
function answering(w: EventTarget, uuid: string, rdns: string, p: unknown): void {
  w.addEventListener('eip6963:requestProvider', () => announce(w, uuid, rdns, p));
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('EIP-6963 : MetaMask d’abord', () => {
  it('io.metamask annoncé l’emporte sur un window.ethereum qui se dit aussi MetaMask (Rabby)', () => {
    const rabby = wallet({ isMetaMask: true, isRabby: true });
    const mm = wallet({ isMetaMask: true });
    const { w } = browser(rabby);
    answering(w, 'u-rabby', 'io.rabby', rabby);
    answering(w, 'u-mm', 'io.metamask', mm);
    expect(provider()).toBe(mm);
  });

  it('io.metamask passe avant Flask ; Flask est retenu s’il est le seul MetaMask', () => {
    const flask = wallet();
    const mm = wallet();
    const rabby = wallet();
    const first = browser();
    answering(first.w, 'u-flask', 'io.metamask.flask', flask);
    answering(first.w, 'u-mm', 'io.metamask', mm);
    expect(provider()).toBe(mm);
    const second = browser();
    answering(second.w, 'u-rabby', 'io.rabby', rabby);
    answering(second.w, 'u-flask', 'io.metamask.flask', flask);
    expect(provider()).toBe(flask);
  });
});

describe('plusieurs portefeuilles injectés', () => {
  it('window.ethereum.providers : le MetaMask sans drapeau concurrent est choisi', () => {
    const rabby = wallet({ isMetaMask: true, isRabby: true });
    const coinbase = wallet({ isCoinbaseWallet: true });
    const phantom = wallet({ isMetaMask: true, isPhantom: true });
    const mm = wallet({ isMetaMask: true });
    browser({ ...wallet({ isMetaMask: true, isRabby: true }), providers: [rabby, coinbase, phantom, mm] });
    expect(provider()).toBe(mm);
  });

  it('un faux MetaMask seul dans la liste passe après un portefeuille annoncé par EIP-6963', () => {
    const fake = wallet({ isMetaMask: true, isRabby: true });
    const other = wallet();
    const { w } = browser({ ...wallet(), providers: [fake] });
    answering(w, 'u-other', 'com.example.wallet', other);
    expect(provider()).toBe(other);
  });
});

describe('replis', () => {
  it('autre portefeuille EIP-6963 avant window.ethereum, dans l’ordre d’arrivée', () => {
    const a = wallet();
    const b = wallet();
    const injected = wallet();
    const { w } = browser(injected);
    answering(w, 'u-a', 'io.rabby', a);
    answering(w, 'u-b', 'app.phantom', b);
    expect(provider()).toBe(a);
  });

  it('sans annonce : window.ethereum', () => {
    const injected = wallet({ isMetaMask: true });
    browser(injected);
    expect(provider()).toBe(injected);
  });

  it('fenêtre sans API d’événements (faux navigateur des tests) : window.ethereum, sans erreur', () => {
    const injected = wallet();
    vi.stubGlobal('window', { ethereum: injected });
    expect(provider()).toBe(injected);
  });

  it('rien d’utilisable : undefined (hors navigateur, ou window.ethereum sans request)', () => {
    vi.stubGlobal('window', undefined);
    expect(provider()).toBeUndefined();
    vi.stubGlobal('window', { ethereum: { isMetaMask: true } });
    expect(provider()).toBeUndefined();
  });
});

describe('annonces', () => {
  it('les annonces invalides sont ignorées ; à uuid égal, la première reste', () => {
    const { w } = browser();
    expect(provider()).toBeUndefined();
    w.dispatchEvent(new CustomEvent('eip6963:announceProvider'));
    announce(w, 'u0', 'io.metamask', { isMetaMask: true });
    announce(w, undefined, 'io.metamask', wallet());
    announce(w, '', 'io.metamask', wallet());
    announce(w, 'u2', 42, wallet());
    expect(provider()).toBeUndefined();
    const first = wallet();
    const later = wallet();
    announce(w, 'u1', 'io.metamask', first);
    announce(w, 'u1', 'io.metamask', later);
    expect(provider()).toBe(first);
  });

  it('la demande d’annonce part une fois par fenêtre, puis à chaque relance', async () => {
    vi.useFakeTimers();
    const { requests } = browser();
    provider();
    provider();
    expect(requests.count).toBe(1);
    const pending = waitProvider();
    expect(requests.count).toBe(2);
    await vi.advanceTimersByTimeAsync(250);
    await expect(pending).resolves.toBeUndefined();
  });
});

describe('waitProvider (relance au clic)', () => {
  it('fournisseur déjà présent : rendu tout de suite, sans nouvelle demande', async () => {
    const injected = wallet();
    const { requests } = browser(injected);
    await expect(waitProvider()).resolves.toBe(injected);
    expect(requests.count).toBe(1);
  });

  it('annonce 100 ms après la relance : résolue sans attendre 250 ms', async () => {
    vi.useFakeTimers();
    const mm = wallet();
    const { w } = browser();
    let got: unknown = 'en attente';
    void waitProvider().then(p => {
      got = p;
    });
    setTimeout(() => announce(w, 'u-mm', 'io.metamask', mm), 100);
    await vi.advanceTimersByTimeAsync(100);
    expect(got).toBe(mm);
  });

  it('injection classique tardive, sans EIP-6963 : vue à l’échéance de 250 ms', async () => {
    vi.useFakeTimers();
    const win: { ethereum?: unknown } = {};
    vi.stubGlobal('window', win);
    const pending = waitProvider();
    const injected = wallet();
    win.ethereum = injected;
    await vi.advanceTimersByTimeAsync(250);
    await expect(pending).resolves.toBe(injected);
  });

  it('hors navigateur : undefined tout de suite', async () => {
    vi.stubGlobal('window', undefined);
    await expect(waitProvider()).resolves.toBeUndefined();
  });
});

describe('message d’aide', () => {
  it('cite l’accès « Sur tous les sites », la navigation privée et le navigateur intégré mobile, sans HTML', () => {
    expect(noWallet()).toMatch(/^MetaMask n’est pas détecté dans ce navigateur\./);
    expect(noWallet()).toMatch(/« Sur tous les sites »/);
    expect(noWallet()).toMatch(/navigation privée/);
    expect(noWallet()).toMatch(/navigateur intégré de l’application MetaMask/);
    expect(noWallet()).not.toMatch(/[<>]/);
  });
});

describe('signataire de l’autorisation de l’agent vérifié (audit MetaMask, 30/11/2026)', () => {
  const AGENT = '0x2222222222222222222222222222222222222222';

  /** MetaMask simulé : `answer` rend la signature à partir du JSON reçu ; `calls` garde les méthodes demandées. */
  /** Message affiché (hl-errors.message) de l'échec de l'autorisation ; le SDK enveloppe l'erreur dans sa cause. */
  async function failure(p: Promise<unknown>): Promise<string> {
    try {
      await p;
    } catch (err) {
      return message(err);
    }
    throw new Error('aucune erreur');
  }

  function signerWallet(answer: (json: string) => Promise<string> | string) {
    const calls: { method: string; params?: unknown[] }[] = [];
    const eth = {
      request: async ({ method, params }: { method: string; params?: unknown[] }) => {
        calls.push({ method, params });
        if (method === 'eth_chainId') return '0xa4b1';
        if (method === 'eth_signTypedData_v4') return answer(params![1] as string);
        throw new Error(method);
      },
    };
    const sent: unknown[] = [];
    const transport = {
      isTestnet: false,
      request: async (_e: string, payload: unknown) => (sent.push(payload), { status: 'ok', response: { type: 'default' } }),
    };
    const master = new ExchangeClient({ transport: transport as never, wallet: metamaskSigner(eth as never, OWNER_ADDRESS) });
    return { master, calls, sent };
  }

  it('a) signature réelle du compte suivi : rendue au SDK, puis envoyée', async () => {
    const { master, calls, sent } = signerWallet(json => signTypedJson(OWNER_KEY, json));
    await master.approveAgent({ agentAddress: AGENT, agentName: 'HyperDashboard' });
    const typed = JSON.parse(calls.find(c => c.method === 'eth_signTypedData_v4')!.params![1] as string);
    expect(typed.primaryType).toBe('HyperliquidTransaction:ApproveAgent');
    expect(typed.domain.name).toBe('HyperliquidSignTransaction');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ action: { type: 'approveAgent', agentAddress: AGENT } });
  });

  it('b) signature par un autre compte : erreur claire, rien n’est envoyé à Hyperliquid', async () => {
    const { master, calls, sent } = signerWallet(json => signTypedJson(OTHER_KEY, json));
    expect(await failure(master.approveAgent({ agentAddress: AGENT, agentName: 'HyperDashboard' }))).toMatch(
      /autre compte \(0x[0-9a-fA-F]{4}…[0-9a-fA-F]{4}\) que le compte suivi .*Rien n’a été envoyé/,
    );
    expect(sent).toHaveLength(0);
    expect(calls.filter(c => c.method !== 'eth_chainId').map(c => c.method)).toEqual(['eth_signTypedData_v4']);
  });

  it('c) signature malformée : erreur, rien n’est envoyé', async () => {
    for (const bad of ['0x1234', 'pas une signature', `0x${'00'.repeat(65)}`]) {
      const { master, sent } = signerWallet(() => bad);
      expect(await failure(master.approveAgent({ agentAddress: AGENT, agentName: 'HyperDashboard' }))).toMatch(/rien n’a été envoyé/);
      expect(sent).toHaveLength(0);
    }
  });

  it('types sans EIP712Domain : erreur avant toute demande au portefeuille', async () => {
    const calls: string[] = [];
    const eth = { request: async ({ method }: { method: string }) => (calls.push(method), `0x${'11'.repeat(65)}`) };
    const signer = metamaskSigner(eth as never, OWNER_ADDRESS);
    await expect(
      signer.signTypedData({ domain: {}, types: { T: [{ name: 'a', type: 'string' }] }, primaryType: 'T', message: { a: 'x' } }),
    ).rejects.toThrow(/rien n’a été envoyé/);
    expect(calls).toEqual([]);
  });

  it('d) même empreinte que hashTypedData de viem pour un type de même forme sans deux-points', () => {
    const domain = {
      name: 'HyperliquidSignTransaction',
      version: '1',
      chainId: 42161,
      verifyingContract: '0x0000000000000000000000000000000000000000',
    } as const;
    const fields = [
      { name: 'hyperliquidChain', type: 'string' },
      { name: 'agentAddress', type: 'address' },
      { name: 'agentName', type: 'string' },
      { name: 'nonce', type: 'uint64' },
    ];
    const types = {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
      HyperliquidTransactionApproveAgent: fields,
    };
    const message = { hyperliquidChain: 'Mainnet', agentAddress: AGENT, agentName: 'HyperDashboard', nonce: 1_800_000_000_000 };
    const args = { domain, types, primaryType: 'HyperliquidTransactionApproveAgent', message };
    const mine = typedDataDigest(args);
    expect(mine).toBe(hashTypedData(args as never));
    // Et le calcul indépendant du faux portefeuille d'essai (à partir du JSON) donne la même empreinte.
    expect(digestOfJson(JSON.stringify(args))).toBe(mine);
  });
});
