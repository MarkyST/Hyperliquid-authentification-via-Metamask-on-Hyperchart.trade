/**
 * Erreurs et comptes rendus du trading Hyperliquid (ordres non protégés, réponses perdues, prix ou actif changés,
 * statuts d'envoi, messages d'erreur lisibles) : découpés de hyperliquid.ts (Q-01, 24/11/2026), qui les réexporte.
 */
import { intlLocale, t } from './i18n';

/**
 * Écart maximal entre le prix montré dans la confirmation d'un ordre au marché et le prix relu juste avant l'envoi
 * (audit H-02, 24/11/2026) : au-delà, l'ordre est refusé avant tout envoi et doit être reconfirmé.
 */
export const CONFIRM_DRIFT = 0.005;

/**
 * Ordre d'entrée exécuté, mais une protection demandée avec lui (stop loss, take profit) n'a pas pu être posée.
 * Ce n'est pas un échec de l'ordre : la position est ouverte, et il ne faut pas le renvoyer.
 */
export class UnprotectedError extends Error {
  constructor(
    readonly done: string,
    readonly missing: string[],
  ) {
    super(`${done}. ${missing.join(' ; ')}`);
    this.name = 'UnprotectedError';
  }
}

/**
 * Ordre dont la réponse s'est perdue (réseau coupé, délai dépassé) et qu'Hyperliquid n'a pas pu confirmer ni
 * démentir : il a peut-être été reçu. Aucun nouvel envoi n'est permis tant qu'il n'est pas retrouvé ou écarté.
 */
export class PendingOrderError extends Error {
  constructor(
    readonly cloid: string,
    cause: string,
  ) {
    super(t('hlErrors.hyperliquidResponseLostCause', { cause }));
    this.name = 'PendingOrderError';
  }
}

/**
 * Statuts d'un envoi d'ordres. Le SDK lève `ApiRequestError` dès qu'un seul des ordres d'un groupe est refusé, en
 * gardant la réponse complète dans `error.response` : une entrée acceptée avec une protection refusée doit être lue
 * comme telle, pas comme un échec global (la renvoyer doublerait l'exposition). null : pas de statuts lisibles.
 */
export function orderStatuses(err: unknown): unknown[] | null {
  const s = (err as { response?: { response?: { data?: { statuses?: unknown } } } } | null)?.response?.response?.data?.statuses;
  return Array.isArray(s) ? s : null;
}

/** Erreur dont on sait que l'ordre n'est pas parti, ou a été refusé par Hyperliquid (réponse reçue). */
export function definitive(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name;
  return name === 'ApiRequestError' || name === 'ValidationError' || name === 'PendingOrderError';
}

/** Ordre retrouvé par son identifiant client : ce qu'on peut en dire à l'utilisateur. */
export function describeFound(status: string): string {
  if (status === 'filled') return t('hlErrors.orderFilled');
  if (status === 'open' || status === 'triggered') return t('hlErrors.orderPlacedInThe');
  if (status === 'canceled' || status.endsWith('Canceled')) return t('hlErrors.orderReceivedThenCanceled', { status });
  if (status === 'rejected' || status.endsWith('Rejected')) throw new Error(t('hlErrors.orderRejectedByHyperliquid', { status }));
  return t('hlErrors.orderReceivedStatus', { status });
}

/**
 * Ordre refusé avant tout envoi : il visait un autre actif que celui du compte ou que celui affiché (changement
 * d'actif pendant sa préparation). Rien n'est parti.
 */
/** Prix trop éloigné de celui de la confirmation (ordre au marché) : refusé avant tout envoi, à reconfirmer. */
export class PriceMovedError extends Error {
  constructor(
    readonly expected: number,
    readonly mid: number,
  ) {
    const pct = (Math.abs(mid / expected - 1) * 100).toLocaleString(intlLocale(), { maximumFractionDigits: 2 });
    super(t('hlErrors.thePriceMovedPct', { pct }));
    this.name = 'PriceMovedError';
  }
}

/** Refuse l'ordre au marché si le prix frais s'écarte de plus de `CONFIRM_DRIFT` du prix confirmé (sans prix confirmé : rien). */
export function checkConfirmedPrice(expected: number | null | undefined, mid: number): void {
  if (!expected || !(expected > 0)) return;
  if (Math.abs(mid / expected - 1) > CONFIRM_DRIFT) throw new PriceMovedError(expected, mid);
}

/**
 * Audit MetaMask (30/11/2026) : la position de l'actif n'est plus celle vue à la confirmation (ordre limite exécuté,
 * autre appareil…). Le levier appliqué ou les TP / SL posés ne seraient plus ceux confirmés : refusé avant tout envoi.
 */
export class PositionChangedError extends Error {
  constructor(
    readonly expected: number,
    readonly now: number,
  ) {
    const size = (v: number) => v.toLocaleString(intlLocale(), { maximumFractionDigits: 8, signDisplay: 'exceptZero' });
    super(t('hlErrors.positionChanged', { before: size(expected), now: size(now) }));
    this.name = 'PositionChangedError';
  }
}

/**
 * Refuse l'entrée si la position signée `now` s'écarte d'au moins un demi-pas de taille (`10 ** -szDecimals / 2`) de
 * celle vue à la confirmation. Sans position confirmée (absente ou null) : aucun contrôle.
 */
export function checkConfirmedPosition(expected: number | null | undefined, now: number, szDecimals: number): void {
  if (expected === null || expected === undefined || !Number.isFinite(expected)) return;
  if (Math.abs(now - expected) >= 10 ** -szDecimals / 2) throw new PositionChangedError(expected, now);
}

export class CoinChangedError extends Error {
  constructor(
    readonly wanted: string,
    readonly current: string,
  ) {
    super(t('hlErrors.assetChangedWantedCurrent', { wanted, current }));
    this.name = 'CoinChangedError';
  }
}

/** « TP et SL » : au plus deux noms. */
const joinNames = (names: string[]): string => (names.length < 2 ? (names[0] ?? '') : t('hlErrors.aAndB', { a: names[0]!, b: names[1]! }));

/**
 * Issue d'une entrée limite groupée avec ses protections : l'entrée d'abord (son refus est une erreur), puis
 * chaque protection, nommée. Une protection refusée n'efface jamais l'entrée acceptée.
 */
export function describeBracket(statuses: unknown[], sent: number, tp: boolean, sl: boolean): string {
  const text = describe(statuses[0]);
  if (sent < 2) return text;
  const names = [tp ? 'TP' : '', sl ? 'SL' : ''].filter(Boolean);
  if (statuses.length < sent) return t('hlErrors.textCheckNamesIn', { text, names: joinNames(names) });
  const refused: string[] = [];
  statuses.slice(1).forEach((st, i) => {
    try {
      describe(st);
    } catch (err) {
      refused.push(t('hlErrors.nameRejectedErr', { name: names[i] ?? t('hlErrors.protection'), err: message(err) }));
    }
  });
  if (refused.length) return t('hlErrors.textButRefusedThe', { text, refused: refused.reduce((a, b) => t('hlErrors.aB', { a, b })) });
  // Rattachés à une entrée qui attend au carnet, TP / SL sont EN ATTENTE : Hyperliquid ne les place qu'une fois
  // l'entrée entièrement exécutée (23/11/2026). Ne jamais les annoncer comme une protection active avant.
  const entryFilled = !!statuses[0] && typeof statuses[0] === 'object' && 'filled' in (statuses[0] as object);
  return entryFilled
    ? t('hlErrors.textWithNamesAttached', { text, names: joinNames(names) })
    : t('hlErrors.textWithNamesAttached2', { text, names: joinNames(names) });
}

export function describe(status: unknown): string {
  if (status && typeof status === 'object') {
    if ('found' in status) return (status as { found: string }).found;
    if ('filled' in status) {
      const f = (status as { filled: { totalSz: string; avgPx: string } }).filled;
      const px = +f.avgPx;
      return t('hlErrors.filledUsdcUsdcAt', {
        usdc: (+f.totalSz * px).toLocaleString(intlLocale(), { maximumFractionDigits: 2 }),
        px: px.toLocaleString(intlLocale()),
      });
    }
    if ('resting' in status) return t('hlErrors.orderPlacedInThe');
    if ('error' in status) throw new Error((status as { error: string }).error);
  }
  if (status === 'waitingForTrigger') return t('hlErrors.conditionalOrderInPlace');
  if (status === 'waitingForFill') return t('hlErrors.orderWaitingToBe');
  return t('hlErrors.orderSent');
}

export function message(err: unknown): string {
  // Les erreurs de viem et du SDK portent le détail dans `shortMessage` ou `details`, et la cause en dessous.
  const e = err as { shortMessage?: string; details?: string; message?: string; cause?: unknown } | undefined;
  const inner = e?.cause as { message?: string } | undefined;
  const text = [e?.shortMessage ?? e?.message ?? String(err), e?.details, inner?.message]
    .filter((x, i, all) => x && all.indexOf(x) === i)
    .join(' — ');
  if (/User rejected|denied/i.test(text)) return t('hlErrors.signatureRejectedInMetamask');
  if (/deposit/i.test(text)) return t('hlErrors.thisAccountHasNot', { text });
  if (/chainId|chain id/i.test(text)) return t('hlErrors.metamaskNetworkRejectedText', { text });
  if (/does not exist|API wallet/i.test(text)) return t('hlErrors.agentWalletUnknownTo');
  if (/Insufficient margin/i.test(text)) return t('hlErrors.insufficientMargin');
  // Action reçue après son échéance (`expiresAfter`) : refusée, donc sans effet (23/11/2026).
  if (/expire|stale/i.test(text) && !/agent/i.test(text)) return t('hlErrors.actionArrivedAfterIts', { text });
  if (/could not immediately match/i.test(text)) return t('hlErrors.noCounterpartyWithinThe');
  return text;
}
