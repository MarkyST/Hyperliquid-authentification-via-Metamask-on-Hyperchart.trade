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

// Détection du portefeuille et liens MetaMask Mobile : dans wallet-provider.ts, sans viem, parce que le bouton
// « Connecter MetaMask » (metamask-help.ts) est chargé au démarrage (audit H-05 du 06/12/2026). Réexportés ici.
export { isMobileWalletEnv, metamaskDeepLink, noWallet, provider, waitProvider, type WalletProvider } from './wallet-provider';
