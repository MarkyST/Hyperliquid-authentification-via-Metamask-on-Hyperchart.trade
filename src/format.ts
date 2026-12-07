import { activeTradingDigits, getActiveTradeChart } from './active-trade-chart';
import { asset, hlTradingCoin } from './asset';
import { getLocale, intlLocale } from './i18n';
const NBSP = ' ';
const cache = new Map<string, Intl.NumberFormat>();
const fixed = (digits: number) => {
  const k = `${intlLocale()}:${digits}`;
  let f = cache.get(k);
  if (!f) cache.set(k, (f = new Intl.NumberFormat(intlLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits })));
  return f;
};
const compactCache = new Map<string, Intl.NumberFormat>();
const compactFmt = () => {
  let f = compactCache.get(intlLocale());
  if (!f) compactCache.set(intlLocale(), (f = new Intl.NumberFormat(intlLocale(), { notation: 'compact', maximumFractionDigits: 1 })));
  return f;
};
/** Séparateur avant « % » : espace insécable en français, aucun en anglais. */
const pctSep = () => (getLocale() === 'fr' ? NBSP : '');

/** Prix, avec les décimales de l'actif affiché (une pour le BTC). */
export const price = (v: number) => fixed(asset.digits).format(v);
/** Prix formaté avec un nombre de décimales précis. */
export const priceAt = (v: number, digits: number) => fixed(digits).format(v);
/** Prix, avec les décimales du graphique de trading actif (principal ou secondaire sélectionné). */
export const tradePrice = (v: number) => fixed(activeTradingDigits()).format(v);
/** Plus petit écart de prix affiché. */
export const tick = () => 10 ** -asset.digits;
/**
 * Pas de prix « rond » des saisies (molette, arrondis) : 1 $ pour le BTC, un dixième de chiffre significatif près
 * pour les autres actifs (0,1 pour l'ETH, 0,00001 pour le DOGE).
 */
export const priceStep = () => 10 ** (1 - asset.digits);
/** Pas de prix « rond » pour le graphique de trading actif. */
export const tradePriceStep = () => 10 ** (1 - activeTradingDigits());
/** Arrondi au pas de saisie. */
export const roundStep = (v: number) => {
  const k = 10 ** (asset.digits - 1);
  return Math.round(v * k) / k;
};
/** Arrondi au pas de saisie pour le graphique de trading actif. */
export const tradeRoundStep = (v: number) => {
  const k = 10 ** (activeTradingDigits() - 1);
  return Math.round(v * k) / k;
};
/** Arrondi au plus petit écart affiché. */
export const roundTick = (v: number) => {
  const k = 10 ** asset.digits;
  return Math.round(v * k) / k;
};
export const int = (v: number) => fixed(0).format(v);
export const num = (v: number, digits = 1) => fixed(digits).format(v);
export const compact = (v: number) => compactFmt().format(v);

export function signed(v: number, digits = 1): string {
  const scale = 10 ** digits;
  const r = Math.round(v * scale) / scale;
  return (r > 0 ? '+' : r < 0 ? '−' : '') + fixed(digits).format(Math.abs(r));
}

/** Ratio → pourcentage signé : 0.0123 → « +1,23 % ». */
export const pct = (ratio: number, digits = 2) => `${signed(ratio * 100, digits)}${pctSep()}%`;
/** Ratio → part entière : 0.38 → « 38 % ». */
export const share = (ratio: number) => `${int(ratio * 100)}${pctSep()}%`;

/**
 * Montant en USDC, la monnaie du compte Hyperliquid : centimes sous 100, dollar entier au-delà. Séparateur de
 * milliers de `toLocaleString` (espace fine insécable) et espace ordinaire avant « USDC », comme l'affichait la
 * carte de trading.
 */
export const usdc = (v: number) => `${v.toLocaleString(intlLocale(), { maximumFractionDigits: Math.abs(v) < 100 ? 2 : 0 })} USDC`;
/** Montant en USDC signé (« +12 USDC », « −3,5 USDC ») ; zéro compte comme positif. */
export const signedUsdc = (v: number) => `${v >= 0 ? '+' : '−'}${usdc(Math.abs(v))}`;
/** Quantité de l'actif affiché, aux décimales de taille d'Hyperliquid (« 0,01 BTC »). */
export const coinQty = (v: number) =>
  `${v.toLocaleString(intlLocale(), { maximumFractionDigits: asset.szDecimals })} ${hlTradingCoin() ?? asset.base}`;
/** Quantité de l'actif du graphique de trading actif (principal ou secondaire sélectionné). */
export const tradeCoinQty = (v: number, szDecimals?: number) => {
  const active = getActiveTradeChart();
  return `${v.toLocaleString(intlLocale(), { maximumFractionDigits: szDecimals ?? active.szDecimals ?? asset.szDecimals })} ${active.hlCoin ?? active.base}`;
};
/**
 * Montant en dollars du backtest (compte fictif) : « 1 234,5 $ » en français, « $1,234.5 » en anglais ; centimes
 * sous 1 000, dollar entier au-delà.
 */
export const usd = (v: number) =>
  v.toLocaleString(intlLocale(), {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
    maximumFractionDigits: Math.abs(v) < 1000 ? 2 : 0,
  });
/** Montant en dollars signé (« +12 $ », « −3,5 $ ») ; zéro compte comme positif. */
export const signedUsd = (v: number) => `${v >= 0 ? '+' : '−'}${usd(Math.abs(v))}`;
/** Quantité de l'actif affiché sans son unité, aux décimales de taille d'Hyperliquid (« 0,012 »). */
export const qty = (v: number) => v.toLocaleString(intlLocale(), { maximumFractionDigits: asset.szDecimals });
/** Adresse raccourcie : « 0x1234…abcd ». */
export const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Taux de financement « neutre », en % par 8 h : le taux d'intérêt de base des contrats perpétuels. */
export const NEUTRAL_FUNDING = 0.01;

export type FundingZone = 'up' | 'flat' | 'down';

/**
 * Zone d'un taux de financement (en % par 8 h), d'après ce qu'il signifie réellement :
 *  - au-dessus du taux neutre : les longs paient une prime, le positionnement est acheteur ;
 *  - entre 0 et le taux neutre : les longs paient encore, mais moins que le taux de base : zone neutre ;
 *  - négatif : ce sont les shorts qui paient, le positionnement est vendeur.
 * Un taux positif n'est donc jamais classé comme vendeur.
 */
export function fundingZone(percent: number): FundingZone {
  return percent > NEUTRAL_FUNDING ? 'up' : percent < 0 ? 'down' : 'flat';
}

const dateCache = new Map<string, { intraday: Intl.DateTimeFormat; daily: Intl.DateTimeFormat }>();
const dates = () => {
  const l = intlLocale();
  let d = dateCache.get(l);
  if (!d) {
    d = {
      intraday: new Intl.DateTimeFormat(l, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
      daily: new Intl.DateTimeFormat(l, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }),
    };
    dateCache.set(l, d);
  }
  return d;
};

/** Horodatage d'une bougie : heure locale en intrajournalier, date UTC pour les bougies journalières. */
export const stamp = (t: number, isDaily: boolean) => (isDaily ? dates().daily : dates().intraday).format(t * 1000);
