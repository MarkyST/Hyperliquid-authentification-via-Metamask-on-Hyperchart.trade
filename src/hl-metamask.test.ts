import { afterEach, describe, expect, it, vi } from 'vitest';
import { noWallet, provider, waitProvider } from './hl-metamask';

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
