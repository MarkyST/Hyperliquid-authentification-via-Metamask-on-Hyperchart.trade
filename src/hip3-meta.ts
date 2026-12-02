/**
 * Métadonnées et conventions canoniques des marchés HIP-3 (Trade.xyz et autres DEX tiers Hyperliquid).
 *
 * Partagé entre le front (`app/src/`) et le collecteur (`app/collector/`) :
 * - Identifiant canonique : `XYZ:TSLA`, `XYZ:NVDA`, `XYZ:SP500` pour Trade.xyz (`dex = 'xyz'`),
 *   ou `HL-<DEX>:<TICKER>` pour tout autre DEX HIP-3 (`HL-IO:NVDA`, `HL-VNTL:SPACEX`).
 * - Symbole API Hyperliquid : `xyz:TSLA`, `io:NVDA`, `vntl:SPACEX`.
 */

export type AssetCategory = 'crypto' | 'stock' | 'index' | 'commodity' | 'fx' | 'pre-ipo';
export type Hip3Category = Exclude<AssetCategory, 'crypto'>;

export const DEFAULT_HIP3_DEXS = ['xyz'] as const;

const KNOWN_HIP3_DEX_LABELS: Readonly<Record<string, string>> = {
  xyz: 'Trade.xyz',
  io: 'EntropyIO',
  para: 'Paragon',
  vntl: 'Ventuals',
  mkts: 'Kinetiq',
  km: 'Kinetiq',
  flx: 'Felix',
  cash: 'dreamcash',
  hyna: 'HyENA',
  abcd: 'ABCDEx',
};

const DEX_RE = /^[a-z0-9]{2,12}$/;
const TICKER_RE = /^[A-Z0-9._-]{1,20}$/;

/** Classification connue des principaux marchés Trade.xyz / HIP-3 ; repli automatique en `stock` pour tout nouveau listing. */
const HIP3_CATALOG: Readonly<Record<string, readonly [Hip3Category, string]>> = {
  // Actions US & internationales
  TSLA: ['stock', 'Tesla'],
  NVDA: ['stock', 'NVIDIA'],
  AAPL: ['stock', 'Apple'],
  MSFT: ['stock', 'Microsoft'],
  GOOGL: ['stock', 'Alphabet (Google)'],
  GOOG: ['stock', 'Alphabet (Google)'],
  AMZN: ['stock', 'Amazon'],
  META: ['stock', 'Meta Platforms'],
  AMD: ['stock', 'AMD'],
  MU: ['stock', 'Micron'],
  PLTR: ['stock', 'Palantir'],
  COIN: ['stock', 'Coinbase'],
  MSTR: ['stock', 'Strategy (MicroStrategy)'],
  HOOD: ['stock', 'Robinhood'],
  NFLX: ['stock', 'Netflix'],
  INTC: ['stock', 'Intel'],
  ORCL: ['stock', 'Oracle'],
  AVGO: ['stock', 'Broadcom'],
  TSM: ['stock', 'TSMC'],
  BABA: ['stock', 'Alibaba'],
  CRCL: ['stock', 'Circle'],
  UBER: ['stock', 'Uber'],
  JPM: ['stock', 'JPMorgan Chase'],
  V: ['stock', 'Visa'],
  MA: ['stock', 'Mastercard'],
  WMT: ['stock', 'Walmart'],
  DIS: ['stock', 'Disney'],
  PYPL: ['stock', 'PayPal'],
  SQ: ['stock', 'Block'],
  SHOP: ['stock', 'Shopify'],
  SNOW: ['stock', 'Snowflake'],
  ARM: ['stock', 'Arm Holdings'],
  SMCI: ['stock', 'Super Micro Computer'],
  RDDT: ['stock', 'Reddit'],
  APP: ['stock', 'AppLovin'],
  GME: ['stock', 'GameStop'],
  AMC: ['stock', 'AMC'],
  MARA: ['stock', 'MARA Holdings'],
  RIOT: ['stock', 'Riot Platforms'],
  // Indices
  XYZ100: ['index', 'Nasdaq 100 (XYZ100)'],
  SP500: ['index', 'S&P 500'],
  US500: ['index', 'S&P 500'],
  USTECH: ['index', 'Nasdaq 100'],
  NDX: ['index', 'Nasdaq 100'],
  DJI: ['index', 'Dow Jones'],
  RUT: ['index', 'Russell 2000'],
  MAG7: ['index', 'Magnificent 7'],
  VIX: ['index', 'VIX'],
  // Matières premières
  GOLD: ['commodity', 'Gold'],
  XAU: ['commodity', 'Gold'],
  SILVER: ['commodity', 'Silver'],
  XAG: ['commodity', 'Silver'],
  CL: ['commodity', 'WTI Crude'],
  WTI: ['commodity', 'WTI Crude'],
  USOIL: ['commodity', 'WTI Crude'],
  BRENTOIL: ['commodity', 'Brent Crude'],
  BRENT: ['commodity', 'Brent Crude'],
  COPPER: ['commodity', 'Copper'],
  NATGAS: ['commodity', 'Natural Gas'],
  PLATINUM: ['commodity', 'Platinum'],
  PALLADIUM: ['commodity', 'Palladium'],
  URANIUM: ['commodity', 'Uranium'],
  // Forex
  JPY: ['fx', 'Japanese Yen (JPY)'],
  EUR: ['fx', 'Euro (EUR)'],
  GBP: ['fx', 'British Pound (GBP)'],
  CHF: ['fx', 'Swiss Franc (CHF)'],
  AUD: ['fx', 'Australian Dollar (AUD)'],
  CAD: ['fx', 'Canadian Dollar (CAD)'],
  DXY: ['fx', 'US Dollar Index (DXY)'],
  // Pré-IPO
  OPENAI: ['pre-ipo', 'OpenAI'],
  OAI: ['pre-ipo', 'OpenAI'],
  SPACEX: ['pre-ipo', 'SpaceX'],
  ANTHROPIC: ['pre-ipo', 'Anthropic'],
  ANTH: ['pre-ipo', 'Anthropic'],
  STRIPE: ['pre-ipo', 'Stripe'],
  DATABRICKS: ['pre-ipo', 'Databricks'],
};

export interface ParsedHip3Id {
  /** Identifiant canonique (`XYZ:TSLA`, `HL-IO:NVDA`). */
  id: string;
  /** Nom du DEX HIP-3 en minuscules (`xyz`, `io`, `vntl`…). */
  dex: string;
  /** Ticker lisible en majuscules (`TSLA`, `NVDA`, `SP500`…). */
  ticker: string;
  /** Symbole exact pour l'API Hyperliquid (`xyz:TSLA`, `io:NVDA`…). */
  symbol: string;
  category: Hip3Category;
  name: string;
}

/** Libellé lisible d'un DEX HIP-3 (`xyz` → `Trade.xyz`). */
export function hip3DexLabel(dex: string): string {
  const low = dex.toLowerCase();
  return KNOWN_HIP3_DEX_LABELS[low] ?? low.toUpperCase();
}

/** Catégorie et nom complet d'un ticker HIP-3 ; repli automatique en `stock` + ticker brut. */
export function hip3Meta(ticker: string): { category: Hip3Category; name: string } {
  const up = ticker.toUpperCase();
  const entry = HIP3_CATALOG[up];
  return entry ? { category: entry[0], name: entry[1] } : { category: 'stock', name: up };
}

/** Construit l'identifiant canonique (`XYZ:TSLA` pour `xyz`, `HL-<DEX>:<TICKER>` pour les autres DEX HIP-3). */
export function hip3CanonicalId(dex: string, ticker: string): string {
  const low = dex.toLowerCase();
  const up = ticker.toUpperCase();
  return low === 'xyz' ? `XYZ:${up}` : `HL-${low.toUpperCase()}:${up}`;
}

/**
 * Extrait le nom de DEX HIP-3 d'un symbole API Hyperliquid (`xyz:NVDA` → `'xyz'`, `flx:TSLA` → `'flx'`),
 * ou `undefined` pour un contrat perpétuel standard (`BTC`, `kPEPE`).
 */
export function hip3DexOfCoin(coin: string): string | undefined {
  const i = coin.indexOf(':');
  if (i <= 0 || i === coin.length - 1) return undefined;
  const dex = coin.slice(0, i).toLowerCase();
  return DEX_RE.test(dex) ? dex : undefined;
}

/**
 * Convertit un symbole API Hyperliquid (`xyz:NVDA` → `XYZ:NVDA`, `flx:TSLA` → `HL-FLX:TSLA`) en identifiant
 * canonique du graphique ; laisse les actifs standards (`BTC`) inchangés.
 */
export function hip3CanonicalFromSymbol(coin: string): string {
  const dex = hip3DexOfCoin(coin);
  if (!dex) return coin;
  const ticker = coin.slice(coin.indexOf(':') + 1).toUpperCase();
  return hip3CanonicalId(dex, ticker);
}

/**
 * Formule officielle Hyperliquid HIP-3 d'index d'actif : `100000 + perpDexIndex * 10000 + indexInMeta`.
 * `perpDexIndex` est l'index (≥ 1) du DEX dans `perpDexs()` (index 0 = `null`, DEX principal).
 */
export function hip3AssetId(perpDexIndex: number, indexInMeta: number): number {
  if (!Number.isInteger(perpDexIndex) || perpDexIndex < 1 || !Number.isInteger(indexInMeta) || indexInMeta < 0)
    throw new RangeError(`Index HIP-3 invalide (dex=${perpDexIndex}, meta=${indexInMeta})`);
  return 100_000 + perpDexIndex * 10_000 + indexInMeta;
}

/** Vrai si un contrat Hyperliquid impose la marge isolée (ex. `onlyIsolated: true`, `marginMode: 'noCross'` / `'strictIsolated'`). */
export function isHip3OnlyIsolated(u: { onlyIsolated?: boolean; marginMode?: string }): boolean {
  return u.onlyIsolated === true || u.marginMode === 'noCross' || u.marginMode === 'strictIsolated';
}

/**
 * Reconnaît un identifiant HIP-3 (`XYZ:TSLA`, `xyz:TSLA`, `HL-IO:NVDA`, `HL-VNTL:SPACEX`) ou retourne `null`.
 * Ne capture jamais les identifiants des plateformes unitaires classiques (`BINANCE:*`, `HYPERLIQUID-PERP:*`…).
 */
export function parseHip3Id(raw: string): ParsedHip3Id | null {
  const trimmed = raw.trim();
  const idx = trimmed.indexOf(':');
  if (idx <= 0 || idx === trimmed.length - 1) return null;
  const prefix = trimmed.slice(0, idx).toUpperCase();
  const ticker = trimmed.slice(idx + 1).toUpperCase();
  if (!TICKER_RE.test(ticker)) return null;

  let dex: string | null = null;
  if (prefix === 'XYZ') {
    dex = 'xyz';
  } else if (prefix.startsWith('HL-') && prefix.length > 3) {
    const candidate = prefix.slice(3).toLowerCase();
    if (DEX_RE.test(candidate)) dex = candidate;
  }
  if (!dex) return null;

  const { category, name } = hip3Meta(ticker);
  return {
    id: hip3CanonicalId(dex, ticker),
    dex,
    ticker,
    symbol: `${dex}:${ticker}`,
    category,
    name,
  };
}

/** Parse la variable d'environnement `HL_HIP3_DEXS` (défaut `['xyz']` si absente ; `""` ou `"none"` désactive). */
export function parseHip3DexsEnv(raw: string | undefined): string[] {
  if (raw === undefined) return [...DEFAULT_HIP3_DEXS];
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === 'none' || trimmed === 'off' || trimmed === '0') return [];
  return [
    ...new Set(
      trimmed
        .split(',')
        .map(s => s.trim())
        .filter(s => DEX_RE.test(s)),
    ),
  ];
}

/**
 * Indique si la séance régulière des actions US (NYSE/Nasdaq, 09:30–16:00 lun–ven, fuseau `America/New_York`)
 * est actuellement ouverte. Calcul purement local, sans appel réseau.
 */
export function isUsMarketOpen(now: Date = new Date()): boolean {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const weekday = parts.find(p => p.type === 'weekday')?.value ?? '';
    if (weekday === 'Sat' || weekday === 'Sun') return false;
    const h = Number(parts.find(p => p.type === 'hour')?.value ?? '0');
    const m = Number(parts.find(p => p.type === 'minute')?.value ?? '0');
    const mins = h * 60 + m;
    return mins >= 9 * 60 + 30 && mins < 16 * 60;
  } catch {
    return false;
  }
}
