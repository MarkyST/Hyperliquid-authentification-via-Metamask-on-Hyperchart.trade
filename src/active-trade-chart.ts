/**
 * Source de vérité de l'actif de trading porté par le graphique actif (graphique principal ou graphique secondaire
 * sélectionné en multi-graphiques). Quand aucun graphique secondaire n'est actif (`override === null`), toutes les
 * valeurs dérivent directement de `asset` (graphique principal), sans changer le comportement à un seul graphique.
 */
import { asset, hlTradingCoin, isSingleCoinId, parseSingleCoinId, singleSpecFromHint } from './asset';

export const ACTIVE_PANEL_EVENT = 'hyperchart:active-panel';

export interface ActiveTradeChart {
  /** 'main' pour le graphique principal, ou le numéro de slot ('1', '2', '3') pour un graphique secondaire. */
  slot: string;
  /** Identifiant brut de l'actif du graphique actif (ex. 'BTC', 'HYPE', 'XYZ:TSLA', 'BINANCE:BTCUSDC'). */
  rawCoin: string;
  /** Symbole perpétuel Hyperliquid tradable, ou null si analyse seule (hors Hyperliquid perp). */
  hlCoin: string | null;
  /** Nom lisible pour les messages (ex. 'HYPE', 'BTC/USDC (Binance Spot)'). */
  label: string;
  /** Devise de base (ex. 'HYPE', 'BTC'). */
  base: string;
  /** Précision de prix (nombre de décimales) pour le formatage et l'arrondi du ticket. */
  digits: number;
  /** Décimales de taille si connues avant chargement du contrat Hyperliquid. */
  szDecimals?: number;
  /** Vrai si l'actif est un perpétuel HIP-3. */
  isHip3?: boolean;
}

export interface ActiveTradeChartChange {
  target: ActiveTradeChart;
  /** Vrai si l'actif tradable (`hlCoin`) ou son mode (tradable / analyse seule) a changé. */
  coinChanged: boolean;
}

let override: ActiveTradeChart | null = null;
const listeners = new Set<(change: ActiveTradeChartChange) => void>();

function mainTarget(): ActiveTradeChart {
  return {
    slot: 'main',
    rawCoin: asset.coin,
    hlCoin: hlTradingCoin(asset),
    label: asset.name,
    base: asset.base,
    digits: asset.digits,
    szDecimals: asset.szDecimals,
    isHip3: !!asset.single?.dex,
  };
}

/** Retourne l'actif de trading du graphique actuellement actif. */
export function getActiveTradeChart(): ActiveTradeChart {
  return override ?? mainTarget();
}

/** Symbole Hyperliquid tradable du graphique actif, ou null si analyse seule. */
export function activeTradingCoin(): string | null {
  return getActiveTradeChart().hlCoin;
}

/** Nombre de décimales de prix du graphique actif. */
export function activeTradingDigits(): number {
  return getActiveTradeChart().digits;
}

/** Résout un actif de graphique secondaire en cible de trading (Hyperliquid perp, HIP-3 ou analyse seule). */
export function resolveMiniTradeChart(slot: string, rawCoin: string, digits?: number): ActiveTradeChart {
  if (isSingleCoinId(rawCoin)) {
    const hint = parseSingleCoinId(rawCoin);
    if (hint) {
      const spec = singleSpecFromHint(hint);
      return {
        slot,
        rawCoin,
        hlCoin: hlTradingCoin(spec),
        label: spec.name,
        base: spec.base,
        digits: digits ?? spec.digits,
        ...(hint.szDecimals !== undefined ? { szDecimals: hint.szDecimals } : {}),
        ...(hint.dex ? { isHip3: true } : {}),
      };
    }
    return { slot, rawCoin, hlCoin: null, label: rawCoin, base: rawCoin, digits: digits ?? 2 };
  }
  return { slot, rawCoin, hlCoin: rawCoin, label: rawCoin, base: rawCoin, digits: digits ?? 2 };
}

/** Sélectionne la cible de trading active (`null` = retour au graphique principal). */
export function setActiveTradeChart(next: ActiveTradeChart | null): void {
  const prev = getActiveTradeChart();
  override = next;
  const target = getActiveTradeChart();
  if (
    prev.slot === target.slot &&
    prev.rawCoin === target.rawCoin &&
    prev.hlCoin === target.hlCoin &&
    prev.digits === target.digits &&
    prev.szDecimals === target.szDecimals &&
    prev.label === target.label
  ) {
    return;
  }
  const coinChanged = prev.hlCoin !== target.hlCoin || prev.rawCoin !== target.rawCoin;
  for (const fn of listeners) fn({ target, coinChanged });
}

/** Met à jour la précision de prix du graphique secondaire actif une fois ses bougies chargées. */
export function updateActiveTradeChartDigits(slot: string, rawCoin: string, digits: number): void {
  if (!override || override.slot !== slot || override.rawCoin !== rawCoin || override.digits === digits) return;
  override = { ...override, digits };
  const target = override;
  for (const fn of listeners) fn({ target, coinChanged: false });
}

/** Abonnement aux changements de graphique actif pour le module de trading. */
export function onActiveTradeChart(fn: (change: ActiveTradeChartChange) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
