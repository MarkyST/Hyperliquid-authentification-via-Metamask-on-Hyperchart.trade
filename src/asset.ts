/**
 * SUBSTITUT pour le dépôt d'audit — ce n'est PAS le fichier de l'application.
 *
 * Le vrai `src/asset.ts` (≈ 750 lignes) résout la liste des marchés sur six places (Binance, Bybit, OKX…) et n'a
 * aucun lien avec le portefeuille. hyperliquid.ts n'en utilise que l'actif affiché (`asset.coin`) et l'actif de
 * repli (`assetFallback`) ; format.ts, les décimales ; active-trade-chart.ts, l'actif tradable du graphique actif.
 * Ce substitut fixe ces valeurs à celles du BTC, comme l'app au démarrage. Les actifs « unitaires » (une seule
 * place, identifiant `PLACE:SYMBOLE`) ne sont pas résolus ici : `parseSingleCoinId` rend toujours null.
 */
export interface AssetSpec {
  coin: string;
  name: string;
  base: string;
  digits: number;
  szDecimals: number;
  /** 'single' pour un graphique d'une seule place ; absent pour un graphique agrégé. */
  mode?: string;
  single?: { exchange?: string; market?: string; symbol?: string; dex?: string };
  /** Autres champs du vrai module (marchés, unités…), sans usage ici : admis pour les essais. */
  [champ: string]: unknown;
}

/** Contrat BTC, actif de départ de l'app (seuls les champs lus par le code publié). */
export const BTC_SPEC: AssetSpec = { coin: 'BTC', name: 'Bitcoin', base: 'BTC', digits: 1, szDecimals: 5 };

/** Indication de catalogue d'un actif unitaire (forme réduite du vrai module). */
export interface SingleCatalogHint {
  id: string;
  base: string;
  szDecimals?: number;
  dex?: string;
  [champ: string]: unknown;
}

/** Identifiant d'actif unitaire (`PLACE:SYMBOLE`), même règle que le vrai module. */
export function isSingleCoinId(coin: string): boolean {
  return coin.includes(':');
}

/** Substitut : le catalogue des actifs unitaires n'est pas publié, aucun identifiant n'est résolu. */
export function parseSingleCoinId(_raw: string): SingleCatalogHint | null {
  return null;
}

/** Substitut : contrat minimal tiré de l'indication (non appelé tant que parseSingleCoinId rend null). */
export function singleSpecFromHint(hint: SingleCatalogHint): AssetSpec {
  return { coin: hint.id, name: hint.id, base: hint.base, digits: 2, szDecimals: hint.szDecimals ?? 0, mode: 'single' };
}

export let asset: AssetSpec = BTC_SPEC;

/** Actif demandé qui n'a pas pu être chargé (l'app est alors repassée sur un autre) ; null sinon. */
export let assetFallback: string | null = null;

/** Réservé aux essais : change l'actif affiché. */
export function setAsset(spec: AssetSpec, fallback: string | null = null): void {
  asset = spec;
  assetFallback = fallback;
}

/** Symbole perpétuel Hyperliquid tradable pour cet actif (même règle que le vrai module). */
export function hlTradingCoin(spec: AssetSpec = asset): string | null {
  if (spec.mode !== 'single') return spec.coin;
  if (spec.single?.exchange === 'hyperliquid' && spec.single.market === 'perp') return spec.single.symbol ?? null;
  return null;
}
