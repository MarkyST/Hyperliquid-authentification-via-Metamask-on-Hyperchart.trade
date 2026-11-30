import { t as tr } from './i18n';
/**
 * Ordres « desk » d'Hyperliquid (MAJ-0021), fonctions pures et testées : tranches d'un ordre échelonné (Scale),
 * plan d'un TWAP natif, lecture des TWAP actifs et bilan d'un envoi groupé. Rien ici n'envoie d'ordre.
 */
import { formatPrice, formatSize } from '@nktkas/hyperliquid/utils';
import { PendingOrderError } from './hl-errors';
import { MIN_NOTIONAL } from './hl-wires';
import type { HlTwap } from './hl-types';

export type ScaleDist = 'linear' | 'low' | 'high';
export const SCALE_MIN = 2;
export const SCALE_MAX = 20;
export const TWAP_MIN_MINUTES = 5;
export const TWAP_MAX_MINUTES = 1440;

export interface ScaleInput {
  buy: boolean;
  low: number;
  high: number;
  usdc: number;
  count: number;
  dist: ScaleDist;
  mid: number | null;
  szDecimals: number;
}
export interface ScaleSlice {
  price: number;
  size: number;
  usdc: number;
  px: string;
  sz: string;
}
export type ScaleResult = { problem: string } | { slices: ScaleSlice[]; totalUsdc: number; totalSize: number };

const floorTo = (v: number, d: number) => Math.floor(v * 10 ** d + 1e-9) / 10 ** d;

/** Poids des tranches, de la plus basse (indice 0) à la plus haute. */
export function scaleWeights(n: number, dist: ScaleDist): number[] {
  return Array.from({ length: n }, (_, k) => (dist === 'low' ? n - k : dist === 'high' ? k + 1 : 1));
}

const buySideMessage = (): string => tr('scaleOrders.scaleBuyRange');
const sellSideMessage = (): string => tr('scaleOrders.scaleSellRange');

export function scaleSlices(i: ScaleInput): ScaleResult {
  const { buy, low, high, usdc, count, mid, szDecimals } = i;
  if (!Number.isInteger(count) || count < SCALE_MIN || count > SCALE_MAX)
    return { problem: tr('scaleOrders.countRange', { min: SCALE_MIN, max: SCALE_MAX }) };
  if (![low, high, usdc].every(v => Number.isFinite(v) && v > 0))
    return { problem: 'Renseigne le prix bas, le prix haut et le montant total.' };
  if (low >= high) return { problem: tr('scaleOrders.priceRange') };
  if (!(mid && mid > 0)) return { problem: 'Prix Hyperliquid inconnu pour l’instant.' };
  if (buy ? high >= mid : low <= mid) return { problem: buy ? buySideMessage() : sellSideMessage() };
  const w = scaleWeights(count, i.dist);
  const total = w.reduce((a, b) => a + b, 0);
  const slices: ScaleSlice[] = [];
  for (let k = 0; k < count; k++) {
    const px = formatPrice(low + ((high - low) * k) / (count - 1), szDecimals);
    if (slices.length && slices[slices.length - 1].px === px) return { problem: tr('scaleOrders.narrowRange') };
    const price = +px;
    const size = floorTo((usdc * w[k]) / total / price, szDecimals);
    if (!(size > 0) || size * price < MIN_NOTIONAL)
      return {
        problem: tr('scaleOrders.minNotional', { min: MIN_NOTIONAL }),
      };
    slices.push({ price, size, usdc: size * price, px, sz: formatSize(size, szDecimals) });
  }
  if (buy ? slices[slices.length - 1].price >= mid : slices[0].price <= mid) return { problem: buy ? buySideMessage() : sellSideMessage() };
  return {
    slices,
    totalUsdc: slices.reduce((a, s) => a + s.usdc, 0),
    totalSize: slices.reduce((a, s) => a + s.size, 0),
  };
}

/** Bilan d'un envoi groupé, ordre par ordre. `unknown` : moins de statuts que d'ordres (réponse incomplète). */
export function describeScale(statuses: readonly unknown[], n: number): { text: string; ok: number; unknown: boolean } {
  if (statuses.length < n)
    return {
      text: tr('scaleOrders.unknownResult', { received: statuses.length, total: n }),
      ok: 0,
      unknown: true,
    };
  let placed = 0;
  let filled = 0;
  let found = 0;
  const errors: string[] = [];
  const has = (s: unknown, k: string) => !!s && typeof s === 'object' && k in s;
  statuses.slice(0, n).forEach((s, k) => {
    if (has(s, 'resting')) placed++;
    else if (has(s, 'filled')) filled++;
    else if (has(s, 'found')) found++;
    else errors.push(`n° ${k + 1} : ${has(s, 'error') ? String((s as { error: unknown }).error) : String(s)}`);
  });
  const ok = placed + filled + found;
  const head =
    ok === n
      ? tr('scaleOrders.allPlaced', { n: n })
      : ok === 0
        ? tr('scaleOrders.allRefused', { n: n })
        : tr('scaleOrders.someRefused', { ok: ok, n: n, rejected: n - ok });
  const extra = [
    filled ? tr('scaleOrders.filled', { n: filled, plural: filled > 1 ? 's' : '' }) : '',
    found ? tr('scaleOrders.recovered', { n: found, plural: found > 1 ? 's' : '' }) : '',
  ].filter(Boolean);
  return {
    text: `${head}${extra.length ? ` (${extra.join(' ; ')})` : ''}${errors.length ? ` — ${errors.join(' ; ')}` : ''}`,
    ok,
    unknown: false,
  };
}

export interface TwapInput {
  buy: boolean;
  usdc: number;
  minutes: number;
  mid: number | null;
  szDecimals: number;
  reduceOnly: boolean;
  /** Taille signée de la position de l'actif (0 sans position). */
  position: number;
}
export type TwapResult = { problem: string } | { size: number; usdc: number };

export function twapMinutesProblem(minutes: number): string | null {
  return Number.isInteger(minutes) && minutes >= TWAP_MIN_MINUTES && minutes <= TWAP_MAX_MINUTES
    ? null
    : tr('scaleOrders.twapDuration', { min: TWAP_MIN_MINUTES, max: TWAP_MAX_MINUTES });
}

export function twapPlan(i: TwapInput): TwapResult {
  const bad = twapMinutesProblem(i.minutes);
  if (bad) return { problem: bad };
  if (!(i.mid && i.mid > 0)) return { problem: 'Prix Hyperliquid inconnu pour l’instant.' };
  if (!(Number.isFinite(i.usdc) && i.usdc > 0)) return { problem: 'Montant du TWAP invalide.' };
  let size = floorTo(i.usdc / i.mid, i.szDecimals);
  if (i.reduceOnly) {
    if (!i.position || i.position > 0 === i.buy) return { problem: tr('scaleOrders.reduceOnly') };
    size = Math.min(size, floorTo(Math.abs(i.position), i.szDecimals));
  }
  if (!(size > 0) || size * i.mid < MIN_NOTIONAL) return { problem: `Montant trop faible : au moins ${MIN_NOTIONAL} USDC.` };
  return { size, usdc: size * i.mid };
}

/** TWAP dont la réponse s'est perdue : il a peut-être été lancé ; à ne pas relancer. */
export class TwapUnknownError extends PendingOrderError {
  constructor(cause: string) {
    super('', cause);
    this.message = tr('scaleOrders.twapUnknown', { cause: cause });
    this.name = 'TwapUnknownError';
  }
}

/** Enregistrement de `twapHistory` (forme lue, réduite aux champs utilisés). */
export interface TwapRecord {
  time: number;
  state: {
    coin: string;
    side: 'B' | 'A';
    sz: string;
    executedSz: string;
    minutes: number;
    randomize: boolean;
    reduceOnly: boolean;
    timestamp: number;
  };
  status: { status: string };
  twapId?: number;
}

/** TWAP actifs : dernier enregistrement de chaque `twapId`, statut « activated », fin prévue non passée. */
export function activeTwaps(history: readonly TwapRecord[], now: number): HlTwap[] {
  const last = new Map<number, TwapRecord>();
  for (const r of history) {
    if (r.twapId === undefined) continue;
    const prev = last.get(r.twapId);
    if (!prev || r.time >= prev.time) last.set(r.twapId, r);
  }
  const out: HlTwap[] = [];
  for (const [id, r] of last) {
    if (r.status.status !== 'activated') continue;
    const endsAt = r.state.timestamp + r.state.minutes * 60_000;
    if (endsAt <= now) continue;
    out.push({
      id,
      coin: r.state.coin,
      buy: r.state.side === 'B',
      size: +r.state.sz,
      executed: +r.state.executedSz,
      minutes: r.state.minutes,
      endsAt,
      reduceOnly: r.state.reduceOnly,
      randomize: r.state.randomize,
    });
  }
  return out.sort((a, b) => a.endsAt - b.endsAt);
}
