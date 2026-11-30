import { concat, encodeAbiParameters, keccak256, toHex, type Hex } from 'viem';
import { privateKeyToAccount, sign } from 'viem/accounts';

/**
 * Audit MetaMask (30/11/2026) : faux MetaMask qui signe VRAIMENT ce que l'app lui demande par eth_signTypedData_v4,
 * avec une clé d'essai. L'empreinte EIP-712 est recalculée ici à la main, à partir du JSON reçu, sans passer par
 * hl-metamask.ts ni par hashDomain/hashStruct de viem : c'est un calcul indépendant de celui de l'app.
 * Seuls les types plats (string, address, bool, uintN, bytes32) sont pris en charge : c'est ce que signe l'app.
 */

type Field = { name: string; type: string };
type Typed = { domain: Record<string, unknown>; types: Record<string, Field[]>; primaryType: string; message: Record<string, unknown> };

/** Clés d'essai (aucune valeur réelle). */
export const OWNER_KEY = `0x${'5a'.repeat(32)}` as const;
export const OTHER_KEY = `0x${'6b'.repeat(32)}` as const;
/** Adresses des clés d'essai. */
export const OWNER_ADDRESS = privateKeyToAccount(OWNER_KEY).address;
export const OTHER_ADDRESS = privateKeyToAccount(OTHER_KEY).address;

/** Champ encodé sur 32 octets, selon EIP-712 (valeurs atomiques ; chaînes hachées). */
function field(type: string, value: unknown): [{ type: string }, unknown] {
  if (type === 'string') return [{ type: 'bytes32' }, keccak256(toHex(String(value)))];
  if (/^u?int\d*$/.test(type)) return [{ type }, BigInt(value as string | number)];
  if (type === 'address' || type === 'bool' || type === 'bytes32') return [{ type }, value];
  throw new Error(`type non pris en charge par le faux portefeuille : ${type}`);
}

/** keccak256(typeHash ‖ champs) d'un type plat. */
function struct(name: string, fields: Field[], data: Record<string, unknown>): Hex {
  const typeHash = keccak256(toHex(`${name}(${fields.map(f => `${f.type} ${f.name}`).join(',')})`));
  const parts = fields.map(f => field(f.type, data[f.name]));
  return keccak256(encodeAbiParameters([{ type: 'bytes32' }, ...parts.map(p => p[0])], [typeHash, ...parts.map(p => p[1])]));
}

/** Empreinte EIP-712 du JSON tel que le reçoit MetaMask. */
export function digestOfJson(json: string): Hex {
  const typed = JSON.parse(json) as Typed;
  const domainFields = typed.types.EIP712Domain;
  const primary = typed.types[typed.primaryType];
  if (!domainFields || !primary) throw new Error('types incomplets');
  return keccak256(
    concat(['0x1901', struct('EIP712Domain', domainFields, typed.domain), struct(typed.primaryType, primary, typed.message)]),
  );
}

/** Signature (r ‖ s ‖ v) du JSON par la clé donnée, comme la rendrait eth_signTypedData_v4. */
export async function signTypedJson(key: Hex, json: string): Promise<Hex> {
  return sign({ hash: digestOfJson(json), privateKey: key, to: 'hex' });
}
