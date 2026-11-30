/**
 * Réseau Hyperliquid visé (MAJ-0021) : testnet seulement pour une recette, avec VITE_HL_TESTNET=1 au build. Jamais en
 * production. En testnet, les clés de stockage des comptes sont séparées (`netKey`) : connexion, agent et intentions
 * d'envoi du réseau principal ne sont ni lus ni effacés.
 */
const env = (import.meta.env ?? {}) as Record<string, string | undefined>;
export const HL_TESTNET = env.VITE_HL_TESTNET === '1';
export const netKey = (key: string): string => (HL_TESTNET ? `${key}:testnet` : key);
