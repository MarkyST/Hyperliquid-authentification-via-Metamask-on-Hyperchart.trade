import { HL_SLOT_KEYS } from './storage-keys';
import { EMPTY_HTML, html, setHtml, type SafeHtml } from './safe-html';
import type { ChartView, TradeLine } from './chart';
import * as f from './format';
import {
  AGENT_DAYS,
  checkTrigger,
  CoinChangedError,
  filledPart,
  Hyperliquid,
  message,
  MIN_NOTIONAL,
  PendingOrderError,
  PositionChangedError,
  PriceMovedError,
  UnprotectedError,
  type HlOrder,
} from './hyperliquid';
import { pctToUsdc, powerPct } from './ticket';
import * as calc from './trade-calc';
import type { Ticket } from './trade-calc';
import { activeTradingCoin, getActiveTradeChart, onActiveTradeChart } from './active-trade-chart';
import { asset, hlTradingCoin, openCoin } from './asset';
import { hip3DexLabel, hip3DexOfCoin } from './hip3-meta';
import { connectButton, RISK_ACK_KEY, riskNotice } from './metamask-help';
import { renderPositions } from './ui/positions-panel';
import { SHARE_ICON } from './ui/icons';
import { createConfirm, exitResult, TradeGate, tpShare, tradeLinesForCoin } from './trade-switch';
import { publishTradeSnapshot } from './trade-lines-bus';
import { onTradingLogout, revokeBeforeLogout, setBeforeLogout } from './trade-logout';
import { onSync, syncInfo } from './sync';
import {
  tradeCoinQty as btc,
  tradePriceStep as priceStep,
  tradeRoundStep as roundStep,
  shortAddr,
  signedUsdc as signedUsd,
  usdc as usd,
} from './format';
import * as desk from './scale-orders';
import * as oc from './one-click';
import { HL_TESTNET, netKey } from './hl-network';
import { OPEN_OVERLAY } from './ui/key-scope';
import { intlLocale, t as tx } from './i18n';

/**
 * Trading Hyperliquid depuis le graphique : carte du compte (position, ordres, ticket au marché), menu du clic
 * droit (ordre limite, take profit, stop loss), lignes de la position et des ordres sur le prix, déplacement d'un
 * ordre en glissant sa ligne. Chaque ordre passe par une fenêtre de confirmation : rien ne part sans « Confirmer ».
 *
 * Deux comptes peuvent être suivis à la fois, chacun avec son propre agent. La carte montre le compte choisi
 * dans ses onglets : le ticket et le clic droit passent les ordres sur ce compte. Le graphique trace les lignes
 * des deux, étiquetées C1 et C2 ; glisser une ligne déplace l'ordre du compte auquel elle appartient.
 *
 * Changement d'actif sans rechargement (docs/CHANGEMENT-ACTIF-A-CHAUD.md, § 3) : chaque action capture l'actif
 * affiché au moment où l'utilisateur voit le prix (clic sur le ticket, ouverture du menu du clic droit, ligne
 * glissée, bouton portant `data-coin`) et le revérifie après chaque attente ; `freeze()` ferme la confirmation
 * ouverte (annulée) et désactive tout, `drain()` attend la fin des envois déjà confirmés, `switched()` passe les
 * comptes et le ticket au nouvel actif.
 */

export interface TradeMenuItem {
  label: string;
  /** Tracé SVG de l'icône, écrit par le gabarit `html` (Trusted Types, 23/11/2026). */
  icon: SafeHtml;
  danger?: boolean;
  /** Entrée grisée : explique pourquoi l'action n'est pas possible à ce prix. */
  disabled?: boolean;
  run: () => void;
}

const TICKET_KEY = 'strate:hl-ticket';
const ACTIVE_KEY = 'strate:hl-active';
/** Taille maximale par ordre (USDC) fixée par l'utilisateur dans la carte, propre à cet appareil (23/11/2026). */
const MAX_ORDER_KEY = 'strate:hl-max-order';
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const css = (name: string) =>
  typeof getComputedStyle === 'function' && typeof document !== 'undefined'
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : '';
/** Sens d'une exécution, tel que publié par Hyperliquid, en français. */
const DIRS: Record<string, string> = {
  'Open Long': tx('tradeUi.openLong'),
  'Close Long': tx('tradeUi.closeLong'),
  'Open Short': tx('tradeUi.openShort'),
  'Close Short': tx('tradeUi.closeShort'),
  'Long > Short': tx('tradeUi.longToShort'),
  'Short > Long': tx('tradeUi.shortToLong'),
  Liquidation: tx('tradeUi.liquidation'),
};
const dir = (d: string) => DIRS[d] ?? d;

/** Ce que la coquille de l'application pilote du trading (menu du clic droit, changement d'actif). */
export interface TradingApi {
  menu: (price: number, line?: TradeLine | null) => TradeMenuItem[];
  /** Début d'une bascule : confirmation ouverte annulée, rien ne peut plus commencer. */
  freeze(): void;
  /** Attend la fin des envois déjà confirmés (entrée puis TP et SL), puis gèle les comptes. */
  drain(): Promise<void>;
  /** Nouvel actif en place : comptes et ticket passés à l'actif affiché, trading dégelé. */
  switched(): void;
  /** Bascule abandonnée (échec ou autre clic) : trading dégelé sur l'actif inchangé. */
  resume(): void;
}

export function setupTrading(chart: ChartView, toast: (title: string, body: string) => void): TradingApi {
  const el = {
    card: $('hl-card'),
    body: $('hl-body'),
    dialog: $<HTMLDialogElement>('trade-dialog'),
    dTitle: $('trade-title'),
    dRows: $('trade-rows'),
    dWarn: $('trade-warn'),
    dOk: $<HTMLButtonElement>('trade-ok'),
    dCancel: $<HTMLButtonElement>('trade-cancel'),
  };
  let ticket: Ticket = { ...calc.DEFAULT_TICKET };
  try {
    // Audit ARC-05 : la quantité enregistrée n'est reprise que pour le même actif (clé commune à tous les actifs).
    ticket = calc.restoreTicket(localStorage.getItem(TICKET_KEY), Infinity, activeTradingCoin() ?? getActiveTradeChart().rawCoin);
  } catch {
    /* stockage inaccessible : réglages par défaut */
  }
  const saveTicket = () => {
    try {
      const { usdc, qty, leverage, cross, side, type, unit, tpsl, riskPct } = ticket;
      const coin = activeTradingCoin() ?? getActiveTradeChart().rawCoin;
      localStorage.setItem(TICKET_KEY, JSON.stringify({ coin, usdc, qty, leverage, cross, side, type, unit, tpsl, riskPct }));
    } catch {
      /* rien */
    }
  };
  let busy = false;
  /** Garde-fou facultatif : taille maximale par ordre (USDC), null sans plafond (`calc.maxOrderInput`). */
  let maxOrder: number | null = null;
  try {
    maxOrder = calc.maxOrderInput(localStorage.getItem(MAX_ORDER_KEY));
  } catch {
    /* stockage inaccessible : pas de plafond */
  }
  /** Avertissement de risque ouvert dans la carte, avant la première activation du trading sur cet appareil. */
  let riskOpen = false;
  /** Mode du ticket (MAJ-0021) : simple (marché / limite), échelonné ou TWAP. Non retenu d'une session à l'autre. */
  let deskMode: 'simple' | 'scale' | 'twap' = 'simple';
  const scale = { low: null as number | null, high: null as number | null, usdc: 500, count: 5, dist: 'linear' as desk.ScaleDist };
  const twapForm = { usdc: 500, minutes: 30, reduce: false, randomize: false };
  /** One-Click (MAJ-0021) : désactivé par défaut, propre à cet appareil. */
  let oneClick = oc.oneClickOn();
  /** Case « J'ai lu et compris » cochée : gardée hors du DOM, la carte étant redessinée à chaque prix. */
  let riskChecked = false;
  const riskAccepted = () => {
    try {
      return localStorage.getItem(RISK_ACK_KEY) !== null;
    } catch {
      return false;
    }
  };
  /** Gel pendant un changement d'actif : aucune action ne commence, les envois confirmés sont attendus. */
  const gate = new TradeGate();
  const confirmBox = createConfirm({ dialog: el.dialog, ok: el.dOk, cancel: el.dCancel });
  let renderTimer = 0;
  // Le flux des comptes arrive par rafales : un rendu tous les 100 ms au plus (minuterie plutôt qu'image
  // d'animation, suspendue quand l'onglet est en arrière-plan alors que les ordres peuvent s'exécuter).
  const schedule = () => {
    if (renderTimer) return;
    renderTimer = window.setTimeout(() => {
      renderTimer = 0;
      render();
    }, 100);
  };
  const accounts = HL_SLOT_KEYS.map(key => new Hyperliquid(schedule, netKey(key)));
  // AUD-F-04 : neutraliser les agents en mémoire dès qu'une déconnexion ou expiration de session (401) survient.
  const dropAllAgents = () => {
    for (const hl of accounts) hl.dropAgent();
  };
  onTradingLogout(dropAllAgents);
  let lastSyncEmail = syncInfo().email;
  onSync(() => {
    const nextEmail = syncInfo().email;
    if (lastSyncEmail !== null && nextEmail !== lastSyncEmail) dropAllAgents();
    lastSyncEmail = nextEmail;
  });
  // Un long ou un short exécuté sur une position ouverte : TP et SL suivent sa nouvelle taille, et c'est dit.
  for (const hl of accounts) hl.onProtectSync = (text, ok) => toast(ok ? tx('tradeUi.tpSlAdjusted') : tx('tradeUi.tpSlToCheck'), text);
  let active = 0;
  try {
    active = Math.min(accounts.length - 1, Math.max(0, Number(localStorage.getItem(ACTIVE_KEY)) || 0));
  } catch {
    /* premier compte */
  }
  const setActive = (k: number) => {
    active = k;
    try {
      localStorage.setItem(ACTIVE_KEY, String(k));
    } catch {
      /* rien */
    }
    render();
  };
  const cur = () => accounts[active];
  /**
   * Levier du ticket borné au maximum du contrat affiché (lu chez Hyperliquid ; 40 tant qu'il ne l'est pas) : la clé
   * du ticket est commune à tous les actifs, un levier enregistré sur un autre contrat n'est jamais repris tel quel.
   * Appelé avant tout usage du levier (rendu, résumé du ticket, préparation d'un ordre).
   */
  const boundLeverage = () => {
    ticket.leverage = calc.leverageBound(ticket.leverage, cur().state.maxLeverage);
  };
  /** Plusieurs comptes suivis : les lignes, menus et confirmations nomment le compte. */
  const multi = () => accounts.filter(a => a.state.address).length > 1;
  const tag = (hl: Hyperliquid) => `C${accounts.indexOf(hl) + 1}`;
  const prefix = (hl: Hyperliquid) => (multi() ? `${tag(hl)} · ` : '');
  const others = (hl: Hyperliquid) => accounts.filter(a => a !== hl && a.state.address).map(a => a.state.address!);

  // ───────────── Confirmation ─────────────

  /**
   * Fenêtre de confirmation ; vrai si l'utilisateur confirme. Contenu préparé par `trade-calc.ts`, qui nomme l'actif
   * de chaque ordre (titre et ligne « Actif », SEC-24) ; le compte est ajouté en tête quand plusieurs sont suivis.
   */
  function confirm(hl: Hyperliquid, c: calc.Confirmation): Promise<boolean> {
    // Audit MetaMask (01/12/2026) : une confirmation déjà ouverte gagne. Son contenu n'est pas touché (sinon le clic
    // destiné à la première validerait la seconde) ; la nouvelle demande est refusée, avec un mot.
    if (confirmBox.isOpen()) {
      toast(c.title, tx('tradeUi.confirmAlreadyOpen'));
      return Promise.resolve(false);
    }
    const { title, warn, tone, ok } = c;
    let rows = c.rows;
    if (multi()) rows = [[tx('tradeUi.account'), `${tag(hl)} · ${shortAddr(hl.state.address!)}`], ...rows];
    el.dTitle.textContent = title;
    setHtml(el.dRows, html`${rows.map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}`);
    el.dWarn.textContent = warn;
    el.dWarn.hidden = !warn;
    el.dOk.textContent = ok;
    el.dOk.dataset.tone = tone;
    // Gelé (changement d'actif en cours) : la confirmation n'est même pas ouverte.
    if (gate.frozen) return Promise.resolve(false);
    return confirmBox.ask();
  }

  /**
   * L'actif visé est-il toujours celui affiché, et le trading dégelé ? Revérifié après chaque attente (relecture du
   * compte, confirmation) : sinon l'action s'arrête là, avec un mot, et rien ne part.
   */
  function stillOn(hl: Hyperliquid, coin: string): boolean {
    const activeChart = getActiveTradeChart();
    const hlCoin = activeChart.hlCoin;
    if (!hlCoin) {
      toast(tx('tradeUi.tradingBlocked'), tx('tradeUi.analysisOnlyToast', { name: activeChart.label, base: activeChart.base }));
      return false;
    }
    if (coin === hlCoin && hl.coin === coin && !gate.frozen) return true;
    toast(tx('tradeUi.integrationOrderCanceled'), tx('tradeUi.integrationAssetChanged', { from: coin, to: hlCoin }));
    return false;
  }

  /**
   * Exécute une action de trading sur un compte, affiche son issue. Refusée pendant un changement d'actif. `kind` :
   * une action sur les ordres (`'order'`) est suivie jusqu'à sa fin, que la bascule attend (`drain`) ; une action du
   * compte (`'account'` : connexion, signature MetaMask) ne dépend pas de l'actif et ne la retient pas.
   */
  function run(
    hl: Hyperliquid,
    label: string,
    action: () => Promise<string | void>,
    kind: 'order' | 'account' = 'order',
  ): Promise<boolean> {
    if (gate.frozen) {
      toast(tx('tradeUi.labelNotSent', { label: `${prefix(hl)}${label}` }), tx('tradeUi.assetSwitchInProgress'));
      return Promise.resolve(false);
    }
    return gate.track(runNow(hl, label, action), kind);
  }

  /** Vrai si l'action a abouti (23/11/2026 : la suite d'une annulation en dépend). */
  async function runNow(hl: Hyperliquid, label: string, action: () => Promise<string | void>): Promise<boolean> {
    // Une action confirmée ne disparaît jamais sans un mot : si une autre est en cours (signature MetaMask en
    // attente, envoi sur l'autre compte), l'utilisateur est prévenu que celle-ci n'est pas partie.
    if (busy) {
      toast(tx('tradeUi.labelNotSent', { label: `${prefix(hl)}${label}` }), tx('tradeUi.anotherActionIsIn'));
      return false;
    }
    busy = true;
    hl.state.error = null;
    render();
    const title = `${prefix(hl)}${label}`;
    let ok = false;
    try {
      const result = await action();
      toast(title, result || tx('tradeUi.done'));
      ok = true;
    } catch (err) {
      // Détail complet dans la console, message lisible dans la carte (il y reste jusqu'à la prochaine action).
      console.error(`[Hyperliquid] ${title}`, err);
      if (err instanceof UnprotectedError) {
        // L'ordre est exécuté : ce n'est pas un échec, c'est une position ouverte sans la protection demandée.
        const todo = tx('tradeUi.missingSetItNow', { missing: err.missing.join(' ; ') });
        hl.state.error = tx('tradeUi.labelFilledProtectionMissing', { label, todo });
        toast(tx('tradeUi.titleFilledProtectionMissing', { title }), tx('tradeUi.doneTodoDoNot', { done: err.done, todo }));
      } else if (err instanceof CoinChangedError || err instanceof PriceMovedError || err instanceof PositionChangedError) {
        // Refusé avant tout envoi : l'actif affiché a changé, ou le prix ou la position ont changé depuis la confirmation.
        hl.state.error = null;
        toast(tx('tradeUi.labelNotSent', { label: title }), message(err));
      } else if (err instanceof PendingOrderError) {
        // Ni succès ni échec : l'ordre a peut-être été reçu. Le dire comme tel, pour qu'il ne soit pas renvoyé.
        hl.state.error = tx('tradeUi.labelResultUnknownMessage', { label, message: message(err) });
        toast(tx('tradeUi.titleResultUnknown', { title }), message(err));
      } else {
        hl.state.error = tx('tradeUi.labelMessage', { label, message: message(err) });
        toast(tx('tradeUi.titleFailed', { title }), message(err));
      }
    }
    busy = false;
    render();
    return ok;
  }

  /**
   * Avant de préparer un ordre : prix, position et ordres du compte doivent être ceux du moment. Après une veille
   * ou une coupure du flux, ils sont relus ; si c'est impossible, l'action s'arrête là avec un message.
   */
  async function upToDate(hl: Hyperliquid): Promise<boolean> {
    try {
      await hl.fresh();
      return true;
    } catch (err) {
      toast(tx('tradeUi.orderNotPossible'), message(err));
      return false;
    }
  }

  // Calculs du ticket : fonctions pures de `trade-calc.ts`, appliquées au ticket et au compte du moment.
  const effectiveLeverage = (hl: Hyperliquid) => calc.effectiveLeverage(ticket, hl.state.position);
  const entryPrice = (hl: Hyperliquid) => calc.entryPrice(ticket, hl.state.mid);
  const refPrice = (hl: Hyperliquid) => calc.refPrice(ticket, hl.state.mid);
  const maxUsd = (hl: Hyperliquid, buy: boolean) => calc.maxUsd(ticket, hl.state, buy);
  const availUsd = (hl: Hyperliquid, buy: boolean) => calc.availUsd(hl.state, buy);
  const tpOf = () => calc.tpOf(ticket);
  const slOf = () => calc.slOf(ticket);
  const plan = (hl: Hyperliquid, buy: boolean, entry: number) => calc.plan(ticket, hl.state, buy, entry, hl.szDecimals);

  /**
   * Entrée depuis le ticket (ou le menu du clic droit : `at` = prix limite visé), avec le TP et le SL du ticket
   * s'ils sont renseignés. Refus, montant, risque et textes de la confirmation : `calc.prepareEntry`.
   */
  async function openEntry(hl: Hyperliquid, coin: string, buy: boolean, at?: number, quick = false, forceMarket = false): Promise<void> {
    if (!(await upToDate(hl)) || !stillOn(hl, coin)) return;
    boundLeverage();
    const d = calc.prepareEntry({
      coin,
      buy,
      at,
      ticket: forceMarket ? { ...ticket, type: 'market' } : ticket,
      state: hl.state,
      szDecimals: hl.szDecimals,
      tpFull: hl.tpSplit().full,
      maxOrderUsd: maxOrder,
    });
    if (calc.refused(d)) return toast(tx('tradeUi.orderNotPossible'), d.problem);
    // Audit MetaMask (30/11/2026) : l'envoi ne lit que l'objet préparé (celui que montre la confirmation), jamais le
    // formulaire, qui peut changer pendant que la fenêtre est ouverte.
    const { limit, entry, plan: pl, tp, sl, reduce, leverage, expectedPosition } = d;
    // One-Click : un ordre limite qui croise le marché passe quand même par la confirmation (montant réel, avertissement).
    const skip = calc.skipConfirmation(quick, d.crossing);
    const ok = skip || (await confirm(hl, d));
    if (!ok || !stillOn(hl, coin)) return;
    // Prix limite à plus de 10 % du marché : seconde confirmation, qui dit l'écart (faute de frappe probable).
    if (d.far && (!(await confirm(hl, d.far)) || !stillOn(hl, coin))) return;
    if (skip) toast(`${prefix(hl)}${d.label}`, 'Demande prise en compte — envoi en attente.');
    await run(hl, d.label, async () => {
      // Ordre parti : les prix du ticket sont vidés, pour ne pas resservir par mégarde.
      const sent = () => {
        ticket.tp = ticket.sl = null;
        if (at === undefined && !forceMarket) ticket.limitPx = null;
      };
      try {
        // Au marché, le prix confirmé accompagne l'ordre : s'il a bougé de plus de 0,5 % d'ici l'envoi, refus.
        // Le levier du ticket est appliqué par `enter`, sous le même verrou, juste avant l'envoi (audit M-08) : un
        // ordre refusé avant l'envoi le laisse inchangé ; sans effet si une position est ouverte (son levier vaut).
        const text = await hl.enter(coin, buy, pl.size, {
          price: limit ? entry : null,
          tp,
          sl,
          reduce,
          expectedMid: limit ? null : entry,
          leverage,
          // Position vue à la confirmation : si elle a changé d'ici l'envoi, rien ne part (PositionChangedError).
          expectedPosition,
        });
        sent();
        return text;
      } catch (err) {
        // Entrée exécutée mais protection refusée, ou peut-être reçue (réponse perdue) : le ticket est vidé aussi,
        // pour qu'un second clic ne renvoie pas le même ordre.
        if (err instanceof UnprotectedError || err instanceof PendingOrderError) sent();
        throw err;
      }
    });
  }

  /**
   * Take profit partiel : ordre limite réduisant seulement pour une part de la position, en plus des autres TP. Le
   * TP complet, s'il existe, est réduit d'autant pour que le total ne dépasse pas la position. Refus, taille et
   * textes de la confirmation : `calc.partialTpConfirmation`.
   */
  async function partialTp(hl: Hyperliquid, coin: string, price: number, share: number): Promise<void> {
    if (!(await upToDate(hl)) || !stillOn(hl, coin)) return;
    const p = hl.state.position;
    const m = hl.state.mid;
    if (!p || !m) return;
    const c = calc.partialTpConfirmation({
      coin,
      price,
      share,
      position: p,
      mid: m,
      mark: hl.state.mark,
      szDecimals: hl.szDecimals,
      split: hl.tpSplit(),
    });
    if (calc.refused(c)) return toast(tx('tradeUi.orderNotPossible'), c.problem);
    const ok = await confirm(hl, c);
    if (ok && stillOn(hl, coin)) await run(hl, tx('tradeUi.partialTp'), () => hl.partialTp(coin, price, c.size));
  }

  /** TP limite complet ou stop loss sur la position (textes : `calc.protectConfirmation`). */
  async function protect(hl: Hyperliquid, coin: string, tpsl: 'tp' | 'sl', price: number): Promise<void> {
    if (!(await upToDate(hl)) || !stillOn(hl, coin)) return;
    const p = hl.state.position;
    const m = hl.state.mid;
    if (!p || !m) return;
    const c = calc.protectConfirmation({
      coin,
      tpsl,
      price,
      position: p,
      mid: m,
      mark: hl.state.mark,
      split: hl.tpSplit(),
      currentSl: hl.state.orders.find(o => o.kind === 'sl'),
    });
    if (calc.refused(c)) return toast(tx('tradeUi.orderNotPossible'), c.problem);
    const ok = await confirm(hl, c);
    if (ok && stillOn(hl, coin))
      await run(hl, tpsl === 'tp' ? tx('tradeUi.takeProfit') : tx('tradeUi.stopLoss'), () => hl.protect(coin, tpsl, price));
  }

  async function closePosition(hl: Hyperliquid, coin: string, fraction: number, quick = false): Promise<void> {
    if (!(await upToDate(hl)) || !stillOn(hl, coin)) return;
    const p = hl.state.position;
    const m = hl.state.mid;
    if (!p || !m) return;
    const c = calc.closeConfirmation(coin, p, m, fraction, hl.szDecimals);
    if (calc.refused(c)) return toast(tx('tradeUi.orderNotPossible'), c.problem);
    const ok = quick || (await confirm(hl, c));
    if (ok && quick) toast(`${prefix(hl)}Fermeture`, 'Demande prise en compte — envoi en attente.');
    if (ok && stillOn(hl, coin))
      await run(hl, tx('tradeUi.closing'), () =>
        hl.close(coin, fraction, {
          expectedMid: c.expectedMid,
          expectedPosition: c.expectedPosition,
          exactSize: c.size,
        }),
      );
  }

  /**
   * Annulation d'un ordre. Entrée exécutée en partie dont le SL rattaché n'était qu'en attente (23/11/2026) : la
   * confirmation dit la position résiduelle et l'état de son stop ; après l'annulation, la position est relue et, si
   * elle n'a toujours aucun stop, un stop loss au même prix est proposé (sa propre confirmation, signé par l'agent).
   */
  async function cancelOrder(hl: Hyperliquid, coin: string, o: HlOrder): Promise<void> {
    if (!stillOn(hl, coin)) return;
    const activeSl = () => hl.state.orders.find(x => x.kind === 'sl') ?? null;
    const ok = await confirm(hl, calc.cancelConfirmation(coin, o, hl.state.position, activeSl()));
    if (!ok || !stillOn(hl, coin)) return;
    const done = await run(hl, tx('tradeUi.cancellation'), async () => {
      await hl.cancel(coin, o);
      return o.children?.length ? tx('tradeUi.orderCanceledWithIts') : tx('tradeUi.orderCanceled');
    });
    if (!done || !o.children?.length || !(await upToDate(hl)) || !stillOn(hl, coin)) return;
    const px = calc.residualStop(o, hl.state.position, activeSl());
    if (px !== null) await protect(hl, coin, 'sl', px);
  }

  async function moveOrder(hl: Hyperliquid, coin: string, o: HlOrder, price: number, quick = false): Promise<void> {
    if (!(await upToDate(hl)) || !stillOn(hl, coin)) return;
    const c = calc.moveConfirmation(coin, o, price, hl.state.position, hl.state.mid, hl.state.mark);
    if (calc.refused(c)) return toast(tx('tradeUi.moveNotPossible'), c.problem);
    // One-Click (30/11/2026) : un ordre limite lâché de l'autre côté du marché passe quand même par la confirmation.
    const skip = calc.skipConfirmation(quick, o.kind === 'limit' && calc.limitCrosses(o.buy, price, hl.state.mid));
    let ok = skip || (await confirm(hl, c));
    // Ordre limite lâché à plus de 10 % du marché : même confirmation renforcée qu'à l'entrée.
    const far = o.kind === 'limit' ? calc.farPriceConfirmation(coin, o.buy, price, hl.state.mid) : null;
    if (ok && far && stillOn(hl, coin)) ok = await confirm(hl, far);
    if (ok && skip)
      toast(tx('tradeUi.quickMove', { prefix: prefix(hl) }), tx('tradeUi.quickMoveQueued', { label: o.label, price: f.tradePrice(price) }));
    if (ok && stillOn(hl, coin))
      await run(hl, tx('tradeUi.move'), async () => {
        await hl.move(coin, o, price);
        return tx('tradeUi.labelAtPrice', { label: o.label, price: f.tradePrice(price) });
      });
  }

  /** Entrées de l'échelle (MAJ-0021), calculées sur le ticket et le compte du moment. */
  function scaleInput(hl: Hyperliquid): desk.ScaleInput {
    return {
      buy: ticket.side === 'buy',
      low: scale.low ?? NaN,
      high: scale.high ?? NaN,
      usdc: scale.usdc,
      count: scale.count,
      dist: scale.dist,
      mid: hl.state.mid,
      szDecimals: hl.szDecimals,
    };
  }

  /** Ordres échelonnés (MAJ-0021) : toujours confirmés, même en One-Click ; tranche éloignée : seconde confirmation. */
  async function submitScale(hl: Hyperliquid, coin: string): Promise<void> {
    if (!(await upToDate(hl)) || !stillOn(hl, coin)) return;
    const buy = ticket.side === 'buy';
    const r = desk.scaleSlices(scaleInput(hl));
    if ('problem' in r) return toast(tx('tradeUi.scaleUnavailable'), r.problem);
    if (maxOrder !== null && r.totalUsdc > maxOrder)
      return toast(
        tx('tradeUi.scaleUnavailable'),
        `Total de ${usd(r.totalUsdc)} au-dessus de ta taille max. par ordre (${usd(maxOrder)}, ${tx('tradeUi.safeguardTitle')}).`,
      );
    const sc = calc.scaleConfirmation(coin, buy, r.slices, scale.dist);
    if (!(await confirm(hl, sc)) || !stillOn(hl, coin)) return;
    const farthest = buy ? r.slices[0].price : r.slices[r.slices.length - 1].price;
    const scFar = calc.farPriceConfirmation(coin, buy, farthest, hl.state.mid);
    if (scFar && (!(await confirm(hl, scFar)) || !stillOn(hl, coin))) return;
    const done = await run(hl, tx('tradeUi.scaleOrders'), () => hl.scale(coin, buy, r.slices));
    if (done) {
      scale.low = scale.high = null;
      render();
    }
  }

  /** TWAP natif (MAJ-0021) : toujours confirmé, même en One-Click. */
  async function submitTwap(hl: Hyperliquid, coin: string): Promise<void> {
    if (!(await upToDate(hl)) || !stillOn(hl, coin)) return;
    const buy = ticket.side === 'buy';
    // Audit MetaMask (30/11/2026) : durée et options figées ici, avant la confirmation ; l'envoi ne relit pas le formulaire.
    const { minutes, reduce, randomize } = twapForm;
    const r = desk.twapPlan({
      buy,
      usdc: twapForm.usdc,
      minutes,
      mid: hl.state.mid,
      szDecimals: hl.szDecimals,
      reduceOnly: reduce,
      position: hl.state.position?.size ?? 0,
    });
    if ('problem' in r) return toast('TWAP impossible', r.problem);
    if (maxOrder !== null && r.usdc > maxOrder)
      return toast(
        'TWAP impossible',
        `Total de ${usd(r.usdc)} au-dessus de ta taille max. par ordre (${usd(maxOrder)}, ${tx('tradeUi.safeguardTitle')}).`,
      );
    const tw = calc.twapConfirmation(coin, buy, r.size, r.usdc, minutes, reduce, randomize);
    if (!(await confirm(hl, tw)) || !stillOn(hl, coin)) return;
    await run(hl, 'TWAP', () => hl.twap(coin, buy, r.size, minutes, reduce, randomize));
  }

  /**
   * Annulation d'un TWAP (MAJ-0021). Audit MetaMask (01/12/2026) : confirmée, comme celle d'un ordre ; annuler un TWAP
   * « réduire seulement » laisse la position ouverte pour le reste, ce n'est pas qu'une réduction du risque.
   */
  async function cancelTwapOrder(hl: Hyperliquid, coin: string, id: number): Promise<void> {
    if (!stillOn(hl, coin)) return;
    const tw = calc.twapToCancel(hl.state, id, coin);
    if (!tw) return toast(tx('tradeUi.twapNotCanceled'), tx('tradeUi.twapNotFound', { id }));
    const ok = await confirm(hl, calc.twapCancelConfirmation(tw));
    if (!ok || !stillOn(hl, coin)) return;
    await run(hl, 'Annulation du TWAP', async () => {
      await hl.cancelTwap(coin, id);
      return tx('tradeUi.twapCanceled', { id: id });
    });
  }

  async function enableOneClick(hl: Hyperliquid): Promise<void> {
    if (!(await confirm(hl, calc.oneClickConfirmation()))) return;
    oneClick = true;
    oc.saveOneClick(true);
    render();
    toast('One-Click Trading', tx('tradeUi.oneClickEnabled'));
  }

  /** Lignes de prévisualisation de l'échelle (MAJ-0021) : pointillés, non glissables, liées à aucun ordre. */
  function scaleLines(): TradeLine[] {
    const hl = cur();
    const coin = activeTradingCoin();
    if (deskMode !== 'scale' || !hl.state.trading || !coin) return [];
    const r = desk.scaleSlices(scaleInput(hl));
    if ('problem' in r) return [];
    const color = css(ticket.side === 'buy' ? '--up' : '--down');
    return r.slices.map((x, k) => ({
      id: `scale:${k}`,
      coin,
      price: x.price,
      color,
      title: `Scale ${k + 1}/${r.slices.length} · ${usd(x.usdc)}`,
      dashed: true,
    }));
  }

  // Les lignes portent le rang de leur compte (« 1:o:123 ») : le glissement vise toujours le bon compte.
  function lineOrder(line: TradeLine): { hl: Hyperliquid; o: HlOrder } | null {
    const { account, key } = calc.parseLineId(line.id);
    const hl = accounts[account];
    const o = hl?.state.orders.find(x => `o:${x.oid}` === key);
    return hl && o ? { hl, o } : null;
  }
  const onTradeDrop = (line: TradeLine, price: number) => {
    const hit = lineOrder(line);
    // La ligne porte l'actif pour lequel elle a été tracée : un glissement commencé avant une bascule est refusé.
    if (hit) void moveOrder(hit.hl, line.coin ?? '', hit.o, roundStep(price), oneClick);
  };
  chart.onTradeDrop = onTradeDrop;

  // ───────────── Rendu ─────────────

  /** Lignes de la position et des ordres du graphique principal (toujours son propre actif). */
  function mainLines(): TradeLine[] {
    const mainCoin = hlTradingCoin();
    if (!mainCoin) return [];
    return tradeLinesForCoin(accounts, mainCoin, { up: css('--up'), down: css('--down'), blue: css('--blue') }, k =>
      multi() ? `C${k + 1} · ` : '',
    );
  }

  /** Onglets des comptes, dès qu'un compte est suivi : le second se connecte depuis son onglet. */
  function tabsHtml(): SafeHtml {
    if (!accounts[0].state.address && !accounts[1].state.address && active === 0) return EMPTY_HTML;
    return html`<div class="hl-tabs" role="tablist">${accounts.map((hl, k) => {
      const s = hl.state;
      const pos = s.position;
      const text = s.address
        ? html`<b>C${k + 1}</b> ${shortAddr(s.address)}${pos ? html` <i data-side="${pos.size > 0 ? 'up' : 'down'}">${pos.size > 0 ? 'L' : 'S'}</i>` : ''}`
        : html`<b>C${k + 1}</b> ${tx('tradeUi.add')}`;
      return html`<button type="button" role="tab" data-tab="${k}" aria-selected="${String(k === active)}">${text}</button>`;
    })}</div>`;
  }

  /** Pastille du titre de la carte Hyperliquid : actif ciblé + résultat latent des positions ouvertes, visibles même carte repliée. */
  const badge = document.getElementById('tab-trade-badge');
  const titleCoin = document.getElementById('hl-title-coin');
  function renderBadge(): void {
    if (titleCoin) {
      const activeChart = getActiveTradeChart();
      const sym = activeChart.hlCoin ?? '';
      titleCoin.hidden = !sym;
      if (titleCoin.textContent !== sym) titleCoin.textContent = sym;
      titleCoin.dataset.secondary = String(activeChart.slot !== 'main');
    }
    if (!badge) return;
    const open = accounts.map(a => a.state.position).filter((p): p is NonNullable<typeof p> => !!p);
    const pnl = open.reduce((sum, p) => sum + p.pnl, 0);
    const text = open.length ? signedUsd(pnl) : '';
    if (badge.textContent !== text) badge.textContent = text;
    badge.dataset.tone = !open.length ? '' : pnl >= 0 ? 'up' : 'down';
  }

  /** Panneau des positions sous le graphique : compte de l'onglet choisi, toutes ses positions et ses ordres. */
  function renderPanel(): void {
    const hl = cur();
    const s = hl.state;
    if (!s.address) return renderPositions(null);
    const p = s.position;
    const hlCoin = activeTradingCoin();
    renderPositions({
      account: `${prefix(hl)}${shortAddr(s.address)}`,
      trading: Boolean(hlCoin) && s.trading,
      busy: busy || gate.frozen,
      shownCoin: hlCoin ?? '',
      positions: s.positions,
      orders: s.orders,
      otherOrders: s.otherOrders,
      // Même condition que le bouton « Stop au point mort » de la carte.
      breakeven: !!(p && hl.triggerPrice() && !checkTrigger(p.size > 0, 'sl', p.entry, hl.triggerPrice()!)),
      accountValue: s.accountValue,
      marginUsed: s.marginUsed,
    });
  }

  /**
   * Rendu de la carte, du panneau des positions et des lignes du graphique. Gelé (changement d'actif en cours) :
   * chaque contrôle de la carte est désactivé, sauf les onglets des comptes.
   */
  function render(): void {
    if (typeof document === 'undefined') return;
    paint();
    if (!gate.frozen) return;
    for (const x of el.body.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>('button, input, select'))
      if (!(x instanceof HTMLButtonElement && x.dataset.tab)) x.disabled = true;
  }

  function paint(): void {
    boundLeverage();
    const activeChart = getActiveTradeChart();
    const scales = scaleLines();
    chart.setTradeLines(activeChart.slot === 'main' ? [...mainLines(), ...scales] : mainLines());
    if (typeof getComputedStyle === 'function') {
      publishTradeSnapshot({
        accounts,
        colors: { up: css('--up'), down: css('--down'), blue: css('--blue') },
        prefix: k => (multi() ? `C${k + 1} · ` : ''),
        hidden: chart.tradeHidden,
        activeSlot: activeChart.slot,
        scaleLines: scales,
        onDrop: onTradeDrop,
        menu: buildMenu,
      });
    }
    renderBadge();
    renderPanel();
    // Saisie en cours dans la carte : elle n'est pas redessinée (le champ perdrait le curseur), elle le sera au
    // changement de valeur.
    if (el.body.contains(document.activeElement) && (document.activeElement as HTMLElement).matches('input, select')) return;
    const hl = cur();
    const s = hl.state;
    el.card.dataset.state = s.address ? (s.trading ? 'trading' : 'watch') : 'off';
    // Les sections repliables ouvertes le restent d'un rendu à l'autre (la carte est redessinée à chaque prix).
    const opened = new Set([...el.body.querySelectorAll('details[open] > summary')].map(x => x.textContent ?? ''));
    queueMicrotask(() => {
      for (const d of el.body.querySelectorAll('details')) if (opened.has(d.querySelector('summary')?.textContent ?? '')) d.open = true;
    });
    const tabs = tabsHtml();
    const hlCoin = activeChart.hlCoin;
    if (!hlCoin) {
      if (activeChart.isHip3) {
        setHtml(
          el.body,
          html`${tabs}
            <p class="note"><b>${activeChart.label}</b> — ${tx('tradeUi.hip3AnalysisOnly')}</p>`,
        );
        return;
      }
      setHtml(
        el.body,
        html`${tabs}
          <p class="note">
            <b>${activeChart.label}</b>${tx('tradeUi.analysisOnlyIntro')}<b>Hyperliquid</b>${tx('tradeUi.analysisOnlyLink')}<b>${tx('tradeUi.aggregatedChart')}</b>.
          </p>
          ${activeChart.slot === 'main' ? html`<div class="hl-acts"><button type="button" class="primary" data-act="open-agg">${tx('tradeUi.openAggregated', { coin: activeChart.base })}</button></div>` : ''}`,
      );
      return;
    }
    if (!s.address) {
      const second = active > 0;
      setHtml(
        el.body,
        html`${tabs}
        ${second ? html`<p class="note">${tx('tradeUi.secondAccountMetamaskLets')}</p>` : ''}
        ${s.keyNote ? html`<p class="note hl-key-note">${s.keyNote}</p>` : ''}
        <div class="hl-acts">${connectButton(busy)}</div>
        <details class="more"><summary>${tx('tradeUi.trackAnAddressWithout')}</summary>
          <form class="hl-watch" data-act="watch"><input name="addr" placeholder="${tx('tradeUi.0xReadOnly')}" autocomplete="off" spellcheck="false" /><button type="submit">${tx('tradeUi.track')}</button></form>
        </details>
        ${s.error ? html`<p class="hl-error">${s.error}</p>` : ''}`,
      );
      return;
    }
    const p = s.position;
    // Position de l'actif affiché, avec ses actions. Quand le panneau des positions est déplié sous le graphique, il
    // la montre déjà avec les mêmes actions : ce bloc est alors masqué par style.css (`.hl-pos`, `.hl-pos-none`).
    const posHtml = p
      ? html`<div class="hl-pos" data-side="${p.size > 0 ? 'up' : 'down'}">
          <div><strong>${p.size > 0 ? tx('tradeUi.long') : tx('tradeUi.short')} ${usd(Math.abs(p.value))}</strong><span class="hl-pos-meta">${p.leverage}× ${p.cross ? tx('tradeUi.cross') : tx('tradeUi.isolated')}<button type="button" class="hl-share" data-pnl-card="${hl.coin}" aria-label="${tx('tradeUi.createAPL')}" title="${tx('tradeUi.pLCard')}">${SHARE_ICON}</button></span></div>
          <dl class="facts">
            <div><dt>${tx('tradeUi.entry')}</dt><dd>${f.tradePrice(p.entry)}</dd></div>
            <div><dt>${tx('tradeUi.hyperliquidPrice')}</dt><dd>${s.mid ? f.tradePrice(s.mid) : '—'}</dd></div>
            <div><dt>${tx('tradeUi.unrealizedPnl')}</dt><dd class="${p.pnl >= 0 ? 'up' : 'down'}">${signedUsd(p.pnl)} <small>${tx('tradeUi.value', { value: f.signed(p.roe * 100, 1) })}</small></dd></div>
            <div><dt>${tx('tradeUi.liquidation')}</dt><dd>${p.liquidation ? f.tradePrice(p.liquidation) : '—'}</dd></div>
          </dl>
          ${s.trading ? html`<div class="hl-acts small"><button type="button" data-close="0.25" data-coin="${hl.coin}">${tx('tradeUi.close25')}</button><button type="button" data-close="0.5" data-coin="${hl.coin}">${tx('tradeUi.50')}</button><button type="button" data-close="1" data-coin="${hl.coin}" class="danger">${tx('tradeUi.closeAll')}</button></div>${hl.triggerPrice() && !checkTrigger(p.size > 0, 'sl', p.entry, hl.triggerPrice()!) ? html`<div class="hl-acts small"><button type="button" data-act="breakeven" data-coin="${hl.coin}" title="${tx('tradeUi.stopLossAtThe')}">${tx('tradeUi.breakevenStop')}</button></div>` : ''}` : ''}
        </div>`
      : html`<p class="note hl-pos-none">${tx('tradeUi.noOpenCoinPosition', { coin: hlCoin })}</p>`;
    const buySide = ticket.side === 'buy';
    const limitMode = ticket.type === 'limit';
    const deskSeg = html`<div class="tk-seg tk-desk" role="group" aria-label="Mode du ticket"><button type="button" data-desk="simple" aria-pressed="${String(deskMode === 'simple')}">Simple</button><button type="button" data-desk="scale" aria-pressed="${String(deskMode === 'scale')}">Scale</button><button type="button" data-desk="twap" aria-pressed="${String(deskMode === 'twap')}">TWAP</button></div>`;
    const sideSeg = html`<div class="tk-side" role="group" aria-label="${tx('tradeUi.side')}"><button type="button" data-side="buy" aria-pressed="${String(buySide)}">${tx('tradeUi.buyLong')}</button><button type="button" data-side="sell" aria-pressed="${String(!buySide)}">${tx('tradeUi.sellShort')}</button></div>`;
    const blocked = busy;
    if (s.onlyIsolated && ticket.cross) ticket.cross = false;
    const hip3Dex = hip3DexOfCoin(hlCoin);
    const hip3Tag = hip3Dex
      ? html`<p class="hl-hip3-badge">${hip3DexLabel(hip3Dex)} · HIP-3${s.onlyIsolated ? ` · ${tx('tradeUi.isolatedOnly')}` : ''}</p>`
      : '';
    const activeAssetHtml = html`<div class="hl-active-asset" data-secondary="${String(activeChart.slot !== 'main')}">
      <span class="hl-active-asset-sym">${hlCoin}</span>
      ${activeChart.slot !== 'main' ? html`<span class="hl-active-asset-slot">${tx('layoutDialog.chart', { n: Number(activeChart.slot) + 1 })}</span>` : ''}
      <span class="hl-active-asset-px">${s.mid ? f.tradePrice(s.mid) : '—'}</span>
    </div>`;
    const ticketHtml = s.trading
      ? deskMode === 'scale'
        ? html`<div class="hl-ticket tk-scale" data-side="${buySide ? 'up' : 'down'}">${hip3Tag}${deskSeg}${sideSeg}
          <div class="tk-pair">
            <label>${tx('tradeUi.scaleLow')}<input type="number" name="scLow" step="${priceStep()}" min="0" value="${scale.low ?? ''}" placeholder="${tx('tradeUi.price')}" /></label>
            <label>${tx('tradeUi.scaleHigh')}<input type="number" name="scHigh" step="${priceStep()}" min="0" value="${scale.high ?? ''}" placeholder="${tx('tradeUi.price')}" /></label>
          </div>
          <div class="tk-field"><span>${tx('tradeUi.totalAmount')}</span><input type="number" name="scUsdc" min="20" step="10" value="${scale.usdc}" /><span class="unit">USDC</span></div>
          <div class="tk-field"><span>${tx('tradeUi.orderCount')}</span><input type="number" name="scCount" min="2" max="20" step="1" value="${scale.count}" /></div>
          <div class="tk-field"><span>${tx('tradeUi.distribution')}</span><select name="scDist"><option value="linear"${scale.dist === 'linear' ? ' selected' : ''}>${tx('tradeUi.evenDistribution')}</option><option value="low"${scale.dist === 'low' ? ' selected' : ''}>${tx('tradeUi.largerLow')}</option><option value="high"${scale.dist === 'high' ? ' selected' : ''}>${tx('tradeUi.largerHigh')}</option></select></div>
          <p class="note">${tx('tradeUi.scaleHelp')}</p>
          <div class="hl-acts small"><button type="button" data-act="scale-clear">${tx('tradeUi.clearRange')}</button></div>
          <button type="button" class="tk-submit ${buySide ? 'buy' : 'sell'}" data-act="scale-submit"${blocked ? ' disabled' : ''}>${buySide ? tx('tradeUi.placeScaleBuy') : tx('tradeUi.placeScaleSell')} · ${hlCoin}</button>
        </div>`
        : deskMode === 'twap'
          ? html`<div class="hl-ticket tk-twap" data-side="${buySide ? 'up' : 'down'}">${hip3Tag}${deskSeg}${sideSeg}
          <div class="tk-field"><span>${tx('tradeUi.totalAmount')}</span><input type="number" name="twUsdc" min="10" step="10" value="${twapForm.usdc}" /><span class="unit">USDC</span></div>
          <div class="tk-field"><span>${tx('tradeUi.duration')}</span><input type="number" name="twMin" min="5" max="1440" step="1" value="${twapForm.minutes}" /><span class="unit">min</span></div>
          <div class="tk-checks">
            <label><input type="checkbox" name="twReduce"${twapForm.reduce ? ' checked' : ''}${p ? '' : ' disabled'} /> ${tx('tradeUi.reduceOnlyLabel')}</label>
            <label><input type="checkbox" name="twRand"${twapForm.randomize ? ' checked' : ''} /> Randomize</label>
          </div>
          <p class="note">${tx('tradeUi.twapHelp')}</p>
          <button type="button" class="tk-submit ${buySide ? 'buy' : 'sell'}" data-act="twap-submit"${blocked ? ' disabled' : ''}>${tx('tradeUi.launchTwap')} · ${hlCoin}</button>
        </div>`
          : html`<div class="hl-ticket" data-side="${buySide ? 'up' : 'down'}">${hip3Tag}${deskSeg}${sideSeg}
          <div class="tk-seg" role="group" aria-label="${tx('tradeUi.orderTypeLabel')}"><button type="button" data-type="market" aria-pressed="${String(!limitMode)}">${tx('tradeUi.marketLabel')}</button><button type="button" data-type="limit" aria-pressed="${String(limitMode)}">${tx('tradeUi.limitLabel')}</button></div>
          <dl class="tk-info">
            <div><dt>${tx('tradeUi.availableForTrading')}</dt><dd data-tk="avail">—</dd></div>
            <div><dt>${tx('tradeUi.positionCurrent')}</dt><dd>${p ? `${p.size > 0 ? '' : '−'}${btc(Math.abs(p.size))}` : `0 ${hlCoin}`}</dd></div>
          </dl>
          ${limitMode ? html`<div class="tk-field"><span>${tx('tradeUi.priceLabel')}</span><input type="number" name="limitPx" step="${priceStep()}" min="0" value="${ticket.limitPx ?? ''}" placeholder="${s.mid ? roundStep(s.mid) : tx('tradeUi.price')}" title="${tx('tradeUi.scrollStep', { step: priceStep(), shift: 10 * priceStep() })}" /><button type="button" class="tk-mini" data-act="mid">${tx('tradeUi.midpoint')}</button></div>` : ''}
          <div class="tk-field"><span>${tx('tradeUi.sizeLabel')}</span><input type="text" inputmode="decimal" name="size" autocomplete="off" title="${tx('tradeUi.scrollSize')}" /><button type="button" class="tk-mini" data-act="unit" title="${tx('tradeUi.switchUnit')}">${ticket.unit === 'btc' ? hlCoin : 'USDC'} ⇄</button></div>
          <div class="tk-slider">
            <div class="tk-track"><input type="range" name="pct" min="0" max="100" step="1" aria-label="${tx('tradeUi.shareOfMaximum')}" title="${tx('tradeUi.dragOrUseThe')}" /><div class="tk-ticks">${[0, 25, 50, 75, 100].map(v => html`<button type="button" data-pct="${v}" style="left:${v}%" aria-label="${tx('tradeUi.value', { value: String(v) })}"></button>`)}</div></div>
            <label class="tk-pct"><input type="number" name="pctBox" min="0" max="100" step="1" aria-label="${tx('tradeUi.percentageOfMaximum')}" /><span>%</span></label>
          </div>
          <div class="tk-checks">
            <label><input type="checkbox" name="reduce"${ticket.reduce ? ' checked' : ''}${p ? '' : ' disabled'} /> ${tx('tradeUi.reduceOnly')}</label>
            <label><input type="checkbox" name="tpsl"${ticket.tpsl ? ' checked' : ''}${ticket.reduce ? ' disabled' : ''} /> TP / SL</label>
          </div>
          ${
            ticket.tpsl && !ticket.reduce
              ? html`<div class="tk-pair">
            <label>${tx('tradeUi.takeProfit')} <input type="number" name="tp" step="${priceStep()}" min="0" value="${ticket.tp ?? ''}" placeholder="${tx('tradeUi.price')}" title="${tx('tradeUi.mouseWheelStepShift2', { step: String(priceStep()), shiftStep: String(10 * priceStep()) })}" /></label>
            <label>${tx('tradeUi.stopLoss')} <input type="number" name="sl" step="${priceStep()}" min="0" value="${ticket.sl ?? ''}" placeholder="${tx('tradeUi.price')}" title="${tx('tradeUi.mouseWheelStepShift2', { step: String(priceStep()), shiftStep: String(10 * priceStep()) })}" /></label>
          </div>
          <div class="tk-risk"><label>${tx('tradeUi.risk')} <input type="number" name="riskPct" step="0.1" min="0.1" max="100" value="${ticket.riskPct}" /><span class="unit">${tx('tradeUi.ofAccount')}</span></label><button type="button" data-act="risk-size" title="${tx('tradeUi.calculatesTheSizeThat')}">${tx('tradeUi.sizeByRisk')}</button></div>`
              : ''
          }
          ${p ? html`<div class="tk-lev"><span>${tx('tradeUi.leverage')}</span><b>${p.leverage}× ${p.cross ? tx('tradeUi.cross') : tx('tradeUi.isolated')}</b><small>${tx('tradeUi.sameAsThePosition')}</small></div>` : html`<div class="tk-lev"><span>${tx('tradeUi.leverage')}</span><input type="number" name="lev" min="1" max="${s.maxLeverage}" step="1" value="${ticket.leverage}" title="${tx('tradeUi.mouseWheel1')}" />${s.onlyIsolated ? html`<select name="mode" disabled title="${tx('tradeUi.isolatedOnlyHip3')}"><option value="iso" selected>${tx('tradeUi.isolated2')}</option></select><small>${tx('tradeUi.isolatedOnly')}</small>` : html`<select name="mode"><option value="cross"${ticket.cross ? ' selected' : ''}>${tx('tradeUi.cross2')}</option><option value="iso"${ticket.cross ? '' : ' selected'}>${tx('tradeUi.isolated2')}</option></select>`}</div>`}
          <button type="button" class="tk-submit ${buySide ? 'buy' : 'sell'}" data-act="submit"${busy ? ' disabled' : ''}>${limitMode ? (buySide ? tx('tradeUi.placeLimitBuy') : tx('tradeUi.placeLimitSell')) : buySide ? tx('tradeUi.buyLong2') : tx('tradeUi.sellShort2')} · ${hlCoin}</button>
          <dl class="tk-info tk-sum" data-tk="sum"></dl>
          <details class="more"><summary>${tx('tradeUi.safeguardTitle')}</summary><label class="tk-field"><span>${tx('tradeUi.orderMax')}</span><input type="number" name="maxOrder" min="${calc.MAX_ORDER_FLOOR}" step="10" value="${maxOrder ?? ''}" placeholder="${tx('tradeUi.none')}" title="${tx('tradeUi.aboveMax')}" /><span class="unit">USDC</span></label><label class="tk-check"><input type="checkbox" name="oneClick"${oneClick ? ' checked' : ''} /> ${tx('tradeUi.oneClickLabel')}</label><p class="note">${tx('tradeUi.confirmationSafeguard', { pct: calc.FAR_LIMIT * 100 })}</p></details>
          <details class="more"><summary>${tx('tradeUi.help')}</summary><p class="note">${tx('tradeUi.orderHelp', { coin: hlCoin })}</p></details>
        </div>`
      : hl.keyPending
        ? html`<div class="hl-acts"><button type="button" class="primary" disabled>${tx('tradeUi.readingTheAgentKey')}</button></div>`
        : riskOpen
          ? riskNotice(riskChecked)
          : html`<div class="hl-acts"><button type="button" class="primary" data-act="enable"${busy ? ' disabled' : ''}>${busy ? tx('tradeUi.signatureRequestedInMetamask') : tx('tradeUi.enableTrading')}</button></div>
         <details class="more"><summary>${tx('tradeUi.howItWorks')}</summary><p class="note">${tx('tradeUi.oneMetamaskSignatureTo', { days: String(AGENT_DAYS) })} ${tx('tradeUi.theAccountMustBe')}</p></details>`;
    const ordersHtml = s.orders.length
      ? html`<ul class="hl-orders">${s.orders.map(
          o =>
            html`<li data-kind="${o.kind}"><strong>${o.label}${tpShare(s, o)}</strong><span>${f.tradePrice(o.price)} · ${exitResult(s, o) !== null ? signedUsd(exitResult(s, o)!) : o.position ? tx('tradeUi.position') : usd(o.size * o.price)}</span>${o.children?.length ? html`<small class="hl-pending">${tx('tradeUi.listPendingActiveOnly', { list: o.children.map(c => `${c.label} ${f.tradePrice(c.price)}`).join(', ') })}${filledPart(o) > 0 ? ` ${tx('tradeUi.entryAlreadyPartlyFilled')}` : ''}</small>` : ''}${s.trading ? html`<button type="button" data-cancel="${o.oid}" data-coin="${hl.coin}" aria-label="${tx('tradeUi.cancel')}">×</button>` : ''}</li>`,
        )}</ul>`
      : '';
    const twaps = s.twapsUser === s.address ? (s.twaps ?? []) : [];
    const twapsHtml = twaps.length
      ? html`<ul class="hl-twaps">${twaps.map(
          t =>
            html`<li data-side="${t.buy ? 'up' : 'down'}"><strong>TWAP ${t.buy ? 'achat' : 'vente'} ${t.coin}</strong><span>${t.executed} / ${t.size} ${t.coin} · fin ${new Date(t.endsAt).toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' })}</span>${s.trading && hlCoin && t.coin === hlCoin ? html`<button type="button" data-twap-cancel="${t.id}" data-coin="${t.coin}" aria-label="${tx('tradeUi.cancelTwap')}">×</button>` : html`<small>${tx('tradeUi.showCoinToCancel', { coin: t.coin })}</small>`}</li>`,
        )}</ul>`
      : '';
    const fillsHtml = s.fills.length
      ? html`<ul class="hl-fills">${s.fills
          .slice(-4)
          .reverse()
          .map(
            x =>
              html`<li data-side="${x.buy ? 'up' : 'down'}"><time>${new Date(x.t * 1000).toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' })}</time> ${dir(x.dir)} ${tx('tradeUi.amountAtPrice', { amount: usd(x.size * x.price), price: f.tradePrice(x.price) })}${x.pnl ? ` · ${signedUsd(x.pnl)}` : ''}</li>`,
          )}</ul>`
      : '';
    setHtml(
      el.body,
      html`${tabs}
      <div class="hl-head"><span class="dot" data-live="${String(s.live)}"></span><span>${shortAddr(s.address)}</span><span class="hl-mode">${s.trading ? tx('tradeUi.tradingEnabled') : s.orphanAgent ? tx('tradeUi.readOnlyAgentStill') : tx('tradeUi.readOnly')}</span>${HL_TESTNET ? html`<span class="hl-net">TESTNET</span>` : ''}${oneClick ? html`<span class="hl-oneclick">One-Click</span>` : ''}<button type="button" data-act="forget">${tx('tradeUi.forget')}</button></div>
      ${activeAssetHtml}
      <dl class="facts">
        <div><dt>${tx('tradeUi.accountValue')}</dt><dd>${s.accountValue === null ? '—' : usd(s.accountValue)}</dd></div>
        <div><dt>${tx('tradeUi.availableForTrading')}</dt><dd>${s.trade ? usd(Math.max(...s.trade.avail)) : s.withdrawable === null ? '—' : usd(s.withdrawable)}</dd></div>
      </dl>
      ${posHtml}${ordersHtml}${twapsHtml}${ticketHtml}${fillsHtml}
      ${s.keyNote ? html`<p class="note hl-key-note">${s.keyNote}</p>` : ''}${walletHtml(hl)}${orphanHtml(hl)}${intentsHtml(hl)}
      ${s.error ? html`<p class="hl-error">${s.error}</p>` : ''}`,
    );
    refreshTicket();
  }

  const sizeText = (hl: Hyperliquid) => calc.sizeText(ticket, hl.state.mid, hl.szDecimals);

  /**
   * Taille, curseur, pourcentage et résumé du ticket mis à jour sans redessiner la carte, pour suivre le curseur,
   * la molette et la saisie en direct. `skip` : le champ en cours de saisie, laissé tel quel.
   */
  function refreshTicket(skip?: string): void {
    boundLeverage();
    const hl = cur();
    const q = <T extends HTMLElement>(sel: string) => el.body.querySelector<T>(sel);
    const sum = q<HTMLElement>('[data-tk="sum"]');
    if (!sum) return;
    const buy = ticket.side === 'buy';
    const max = maxUsd(hl, buy);
    const pct = Math.round(powerPct(calc.orderUsdc(ticket, refPrice(hl)), max));
    const avail = availUsd(hl, buy);
    q<HTMLElement>('[data-tk="avail"]')!.textContent = ticket.reduce
      ? tx('tradeUi.amountToReduce', { amount: usd(max) })
      : avail === null
        ? '—'
        : tx('tradeUi.availMaxMax', { avail: usd(avail), max: usd(max) });
    const set = (name: string, v: string) => {
      const i = q<HTMLInputElement>(`input[name="${name}"]`);
      if (i && name !== skip && i.value !== v) i.value = v;
    };
    set('size', sizeText(hl));
    set('pct', String(pct));
    set('pctBox', String(pct));
    q<HTMLElement>('.tk-track')?.style.setProperty('--fill', `${pct}%`);
    const entry = entryPrice(hl);
    if (!entry) {
      setHtml(
        sum,
        html`<div><dt>${ticket.type === 'limit' ? tx('tradeUi.enterALimitPrice') : tx('tradeUi.waitingForHyperliquidPrice')}</dt><dd></dd></div>`,
      );
      return;
    }
    const pl = plan(hl, buy, entry);
    const row = (k: string, v: string, tone = '') => html`<div><dt>${k}</dt><dd class="${tone}">${v}</dd></div>`;
    setHtml(
      sum,
      html`${[
        row(tx('tradeUi.orderValue'), `${usd(pl.notional)} · ${btc(pl.size)}`),
        row(tx('tradeUi.requiredMargin'), ticket.reduce ? '—' : usd(pl.notional / effectiveLeverage(hl))),
        pl.risk !== null
          ? row(
              tx('tradeUi.lossAtStop'),
              `${signedUsd(-pl.risk)}${pl.riskShare !== null ? ` · ${tx('tradeUi.shareOfAccount', { share: calc.pctText(pl.riskShare) })}` : ''}`,
              'down',
            )
          : '',
        pl.reward !== null
          ? row(tx('tradeUi.gainAtTp'), `${signedUsd(pl.reward)}${pl.rr !== null ? ` · ${calc.rrText(pl.rr)} R` : ''}`, 'up')
          : '',
        pl.problem
          ? row(tx('tradeUi.warning'), pl.problem, 'down')
          : max > 0 && pl.notional > max * 1.001
            ? row(tx('tradeUi.warning'), tx('tradeUi.aboveTheMaximumAvailable'), 'down')
            : calc.overMaxOrder(pl.notional, maxOrder)
              ? row(tx('tradeUi.warning'), tx('tradeUi.aboveYourMaximumSize', { max: usd(maxOrder!) }), 'down')
              : '',
      ]}`,
    );
  }

  /** Règle la taille sur un pourcentage du maximum, sans redessiner la carte. */
  function setPct(pct: number, skip?: string): void {
    const max = maxUsd(cur(), ticket.side === 'buy');
    if (!(max > 0)) return;
    calc.setUsdc(ticket, Math.max(MIN_NOTIONAL, pctToUsdc(pct, max)), refPrice(cur()));
    saveTicket();
    refreshTicket(skip);
  }

  /** Molette : `n` crans vers le haut ou le bas, ×5 (taille) ou ×10 (prix) avec Maj. */
  function wheelStep(t: HTMLInputElement, up: boolean, shift: boolean, n = 1): void {
    const hl = cur();
    const dir = (up ? 1 : -1) * n;
    if (t.name === 'pct' || t.name === 'pctBox' || t.name === 'size') {
      const max = maxUsd(hl, ticket.side === 'buy');
      if (max > 0) return setPct(Math.round(powerPct(calc.orderUsdc(ticket, refPrice(hl)), max)) + (shift ? 5 : 1) * dir);
      // Maximum inconnu : pas de 10 USDC (100 avec Maj).
      calc.setUsdc(ticket, Math.max(MIN_NOTIONAL, calc.orderUsdc(ticket, refPrice(hl)) + (shift ? 100 : 10) * dir), refPrice(hl));
      saveTicket();
      return refreshTicket();
    }
    if (t.name === 'lev') {
      ticket.leverage = calc.leverageStep(ticket.leverage, dir, hl.state.maxLeverage);
      t.value = String(ticket.leverage);
      saveTicket();
      return refreshTicket();
    }
    if (t.name === 'limitPx' || t.name === 'tp' || t.name === 'sl') {
      const base = +t.value > 0 ? +t.value : roundStep(hl.state.mid ?? 0);
      if (!base) return;
      const v = Math.max(priceStep(), roundStep(base + (shift ? 10 : 1) * priceStep() * dir));
      t.value = String(v);
      if (t.name === 'limitPx') ticket.limitPx = v;
      else ticket[t.name as 'tp' | 'sl'] = v;
      refreshTicket();
    }
  }

  /**
   * Agent connu dont la clé n'est pas utilisable ici (perdue, illisible) : il reste autorisé chez Hyperliquid jusqu'à
   * son échéance, la carte le dit et propose de le révoquer (signature du compte, 23/11/2026).
   */
  function orphanHtml(hl: Hyperliquid): SafeHtml {
    const a = hl.state.orphanAgent;
    if (!a || hl.state.trading) return EMPTY_HTML;
    const until = a.until ? tx('tradeUi.untilDate', { date: calc.dateText(a.until) }) : tx('tradeUi.noKnownExpiry');
    return html`<div class="hl-partner">
        <p><b>${tx('tradeUi.agentStillAuthorizedOn', { until })}</b>${tx('tradeUi.addressThisBrowserNo', { address: a.address ? ` (${shortAddr(a.address)})` : '' })}</p>
        <div class="hl-acts small"><button type="button" class="primary" data-act="revoke"${busy ? ' disabled' : ''}>${tx('tradeUi.revoke')}</button></div>
      </div>`;
  }

  /**
   * Audit S-02 (23/11/2026) : MetaMask expose un autre compte que le compte suivi (ordres et signatures gelés, bouton
   * pour continuer avec le compte suivi), ou n'en expose plus aucun (simple remarque).
   */
  function walletHtml(hl: Hyperliquid): SafeHtml {
    const note = hl.state.walletNote;
    if (!note) return EMPTY_HTML;
    if (!hl.walletMismatch) return html`<p class="note hl-key-note">${note}</p>`;
    return html`<div class="hl-partner">
        <p><b>${tx('tradeUi.differentMetamaskAccount')}</b> · ${note}</p>
        <div class="hl-acts small"><button type="button" class="primary" data-act="wallet-continue"${busy ? ' disabled' : ''}>${tx('tradeUi.continueWithAddress', { address: shortAddr(hl.state.address ?? '') })}</button></div>
      </div>`;
  }

  /**
   * Ordre dont la réponse s'est perdue (23/11/2026) : tant que son sort n'est pas tranché, les ouvertures sont bloquées
   * (fermer, annuler et poser un stop restent possibles). Le bouton le rapproche avec Hyperliquid.
   */
  function intentsHtml(hl: Hyperliquid): SafeHtml {
    const list = hl.state.intents;
    if (!list.length) return EMPTY_HTML;
    const when = new Date(Math.max(...list.map(i => i.at))).toLocaleTimeString(intlLocale());
    return html`<div class="hl-partner">
        <p><b>${tx('tradeUi.pendingOrder')}</b> ${tx('tradeUi.sentAtWhenHyperliquid', { when })}</p>
        <div class="hl-acts small"><button type="button" class="primary" data-act="check-pending"${busy ? ' disabled' : ''}>${tx('tradeUi.checkPendingOrder')}</button></div>
      </div>`;
  }

  /**
   * Activation du trading (23/11/2026) : AVANT la signature, ce qui doit être su (clé gardée en mémoire seulement
   * faute de coffre ; agent HyperChart d'un autre navigateur qui sera remplacé).
   */
  async function enableTrading(hl: Hyperliquid): Promise<void> {
    if (busy) return;
    let check: Awaited<ReturnType<Hyperliquid['activationCheck']>>;
    try {
      check = await hl.activationCheck();
    } catch {
      check = { sessionOnly: false, replaced: null };
    }
    const pre = calc.activationConfirmation(check);
    if (pre && !(await confirm(hl, pre))) return;
    await run(
      hl,
      tx('tradeUi.tradingActivation'),
      async () => {
        const r = await hl.enableTrading();
        return r.agent;
      },
      'account',
    );
  }

  /** Révocation de l'agent sans oublier le compte (agent sans clé utilisable ici, 23/11/2026). */
  async function revokeOnly(hl: Hyperliquid): Promise<void> {
    const agent = hl.state.orphanAgent ?? { address: null, until: hl.state.agentUntil };
    if (!(await confirm(hl, calc.revokeConfirmation(agent)))) return;
    await run(hl, tx('tradeUi.agentRevocation'), async () => (await hl.revokeAgent()).text, 'account');
  }

  /**
   * « Oublier » : un compte dont le trading est activé a un agent autorisé chez Hyperliquid. Effacer sa clé d'ici
   * ne le désactive pas : une copie de la clé resterait utilisable jusqu'à son expiration. L'agent est donc révoqué
   * d'abord (une signature MetaMask) ; si la révocation échoue, l'oubli seul reste possible, en connaissance de cause.
   */
  async function forgetAccount(hl: Hyperliquid): Promise<void> {
    const done = () => {
      // Le second compte oublié : retour au premier.
      if (active > 0) setActive(0);
    };
    // Agent encore autorisé, même sans clé utilisable ici (23/11/2026) : révoqué d'abord, comme un agent actif.
    if (!hl.state.trading && !hl.state.orphanAgent) return void (await hl.forget().then(done));
    const until = hl.state.agentUntil ?? hl.state.orphanAgent?.until ?? null;
    const expiry = until
      ? new Date(until).toLocaleDateString(intlLocale(), { day: 'numeric', month: 'long', year: 'numeric' })
      : tx('tradeUi.noExpiry');
    // Action du compte, pas d'un ordre : aucun actif à nommer.
    const ok = await confirm(hl, {
      title: tx('tradeUi.forgetThisAccount'),
      rows: [
        [tx('tradeUi.tradingAgent'), tx('tradeUi.revokedOnHyperliquid')],
        [tx('tradeUi.agentKey'), tx('tradeUi.erasedFromThisBrowser')],
        [tx('tradeUi.signature'), tx('tradeUi.oneInMetamask')],
      ],
      warn: tx('tradeUi.revocationMakesTheKey'),
      tone: 'flat',
      ok: tx('tradeUi.revokeAndForget'),
    });
    if (!ok || busy) return;
    busy = true;
    hl.state.error = null;
    render();
    let failure: unknown = null;
    let revoked = '';
    const address = hl.state.address;
    try {
      revoked = (await hl.revokeAgent()).text;
    } catch (err) {
      console.error(`[Hyperliquid] ${prefix(hl)}Révocation de l’agent`, err); // i18n-ignore
      failure = err;
    }
    busy = false;
    render();
    // Compte suivi changé pendant la signature (audit M-09) : le nouveau compte n'est pas oublié à sa place.
    if (hl.state.address !== address)
      return toast(
        `${prefix(hl)}${tx('tradeUi.accountNotForgotten')}`,
        failure === null ? tx('tradeUi.theTrackedAccountChanged') : message(failure),
      );
    if (failure === null) {
      await hl.forget().then(done);
      return toast(`${prefix(hl)}${tx('tradeUi.accountForgotten')}`, tx('tradeUi.revokedKeyErasedFrom', { revoked }));
    }
    const anyway = await confirm(hl, {
      title: tx('tradeUi.revocationNotPossible'),
      rows: [
        [tx('tradeUi.reason'), message(failure)],
        [tx('tradeUi.agentValidUntil'), expiry],
      ],
      warn: tx('tradeUi.forgettingAnywayErasesThe'),
      tone: 'down',
      ok: tx('tradeUi.forgetAnyway'),
    });
    if (!anyway) return;
    await hl.forget().then(done);
    toast(`${prefix(hl)}${tx('tradeUi.accountForgotten')}`, tx('tradeUi.keyErasedFromThis'));
  }

  /**
   * Déconnexion volontaire depuis le menu Compte (audit MetaMask, 01/12/2026, `trade-logout.ts`) : chaque compte suivi
   * dont l'agent est encore autorisé (trading activé, ou agent connu sans clé ici) se voit proposer sa révocation, sur
   * le modèle de « Oublier ». Vrai : la déconnexion continue ; faux : l'utilisateur l'abandonne.
   */
  async function revokeAgentsBeforeLogout(): Promise<boolean> {
    // Clés en cours de lecture (page tout juste chargée) : attendues, sinon un agent serait oublié sans être proposé.
    await Promise.all(accounts.map(a => a.whenKeyReady().catch(() => {})));
    const withAgent = accounts.filter(a => a.state.address && (a.state.trading || a.state.orphanAgent));
    const items = withAgent.map(hl => ({
      hl,
      until: hl.state.agentUntil ?? hl.state.orphanAgent?.until ?? null,
      revoke: () => run(hl, tx('tradeUi.agentRevocation'), async () => (await hl.revokeAgent()).text, 'account'),
    }));
    return revokeBeforeLogout(items, async (kind, { hl, until }) => {
      if (kind === 'revoke') return await confirm(hl, calc.logoutRevokeConfirmation(until));
      return await confirm(hl, calc.logoutAnywayConfirmation(until));
    });
  }
  setBeforeLogout(revokeAgentsBeforeLogout);

  // ───────────── Événements de la carte ─────────────

  /**
   * Actions sur la position et les ordres de l'actif affiché, communes à la carte et au panneau des positions :
   * fermeture d'une part (`data-close`), stop au point mort, annulation d'un ordre (`data-cancel`). Toutes passent
   * par leur fenêtre de confirmation. Vrai si le bouton était l'une d'elles.
   */
  /**
   * Carte P&L partageable d'une position ouverte (lecture seule : aucun ordre, ni clé d'agent, ni MetaMask). Modules
   * chargés à la demande : rien n'est ajouté au démarrage de l'application. Le prix de marque n'est connu que pour
   * l'actif affiché ; pour un autre actif, la carte le déduit de la valeur et de la taille de la position.
   */
  function openPositionCard(hl: Hyperliquid, coin: string): void {
    const p = (coin === hl.coin ? hl.state.position : null) ?? hl.state.positions.find(x => x.coin === coin) ?? null;
    if (!p) return;
    const mark = coin === hl.coin ? (hl.state.mark ?? hl.state.mid) : null;
    void Promise.all([import('./pnl-card-model'), import('./pnl-card')])
      .then(([m, ui]) => ui.openPnlCard(m.fromOpenPosition(p, coin, mark)))
      .catch(err => toast(tx('tradeUi.pLCard'), message(err)));
  }

  function positionAction(hl: Hyperliquid, t: HTMLElement): boolean {
    if (t.dataset.act !== 'breakeven' && !t.dataset.close && !t.dataset.cancel) return false;
    // Le bouton porte l'actif de la ligne où il a été dessiné : resté à l'écran après une bascule, il viserait la
    // position du nouvel actif. Il est ignoré.
    const coin = t.dataset.coin ?? '';
    if (!stillOn(hl, coin)) return true;
    if (t.dataset.act === 'breakeven') {
      const p = hl.state.position;
      if (p) void protect(hl, coin, 'sl', roundStep(p.entry));
    } else if (t.dataset.close) void closePosition(hl, coin, +t.dataset.close);
    else if (t.dataset.cancel) {
      const o = hl.state.orders.find(x => x.oid === +t.dataset.cancel!);
      if (o) void cancelOrder(hl, coin, o);
    }
    return true;
  }

  el.body.addEventListener('click', e => {
    const t = (e.target as HTMLElement).closest('button');
    if (!t) return;
    if (t.dataset.tab) return setActive(+t.dataset.tab);
    if (t.dataset.act === 'open-agg') return openCoin(asset.base);
    // Carte P&L : lecture seule, possible même pendant une action de trading.
    if (t.dataset.pnlCard) return openPositionCard(cur(), t.dataset.pnlCard);
    if (busy || gate.frozen) return;
    const hl = cur();
    const act = t.dataset.act;
    if (act === 'connect')
      void run(
        hl,
        tx('tradeUi.connection'),
        async () => {
          await hl.connect(others(hl));
          return tx('tradeUi.accountConnectedReadOnly');
        },
        'account',
      );
    else if (act === 'enable' && !riskAccepted()) {
      // Première activation sur cet appareil : l'avertissement de risque d'abord, à cocher une fois.
      riskOpen = true;
      render();
    } else if (act === 'risk-cancel') {
      riskOpen = riskChecked = false;
      render();
    } else if (act === 'risk-accept') {
      if (!riskChecked) return;
      try {
        localStorage.setItem(RISK_ACK_KEY, String(Date.now()));
      } catch {
        /* stockage indisponible : l'avertissement reviendra à la prochaine activation */
      }
      riskOpen = riskChecked = false;
      render();
      void enableTrading(hl);
    } else if (act === 'enable') void enableTrading(hl);
    else if (act === 'forget') void forgetAccount(hl);
    else if (act === 'revoke') void revokeOnly(hl);
    else if (act === 'wallet-continue') hl.confirmWallet();
    else if (act === 'check-pending') void run(hl, tx('tradeUi.pendingOrder'), () => hl.checkPending(), 'account');
    else if (act === 'submit') void openEntry(hl, activeTradingCoin() ?? '', ticket.side === 'buy');
    else if (act === 'scale-submit') void submitScale(hl, activeTradingCoin() ?? '');
    else if (act === 'twap-submit') void submitTwap(hl, activeTradingCoin() ?? '');
    else if (act === 'scale-clear') {
      scale.low = scale.high = null;
      render();
    } else if (t.dataset.twapCancel) void cancelTwapOrder(hl, t.dataset.coin ?? '', Number(t.dataset.twapCancel));
    else if (t.dataset.desk) {
      deskMode = t.dataset.desk === 'scale' ? 'scale' : t.dataset.desk === 'twap' ? 'twap' : 'simple';
      render();
    } else if (t.dataset.side) {
      ticket.side = t.dataset.side === 'sell' ? 'sell' : 'buy';
      saveTicket();
      render();
    } else if (t.dataset.type) {
      ticket.type = t.dataset.type === 'limit' ? 'limit' : 'market';
      saveTicket();
      render();
    } else if (t.dataset.pct) setPct(+t.dataset.pct);
    else if (act === 'unit') {
      calc.switchUnit(ticket, refPrice(hl));
      saveTicket();
      render();
    } else if (act === 'mid') {
      if (hl.state.mid) ticket.limitPx = roundStep(hl.state.mid);
      render();
    } else if (act === 'risk-size') {
      const r = calc.riskSize(ticket, hl.state, ticket.side === 'buy');
      if (calc.refused(r)) return toast(tx('tradeUi.sizeByRisk'), r.problem);
      calc.setUsdc(ticket, r.usdc, refPrice(hl));
      saveTicket();
      refreshTicket();
      if (r.warning) toast(tx('tradeUi.sizeByRisk'), r.warning);
    } else positionAction(hl, t);
  });
  // Panneau des positions sous le graphique : ses boutons (ligne de l'actif affiché seulement) passent par le même
  // code que ceux de la carte, avec les mêmes confirmations, sur le compte de l'onglet choisi.
  document.getElementById('pos-body')?.addEventListener('click', e => {
    const t = (e.target as HTMLElement).closest('button');
    if (!t) return;
    if (t.dataset.pnlCard) return openPositionCard(cur(), t.dataset.pnlCard);
    if (busy || gate.frozen) return;
    positionAction(cur(), t);
  });
  el.body.addEventListener('submit', e => {
    e.preventDefault();
    const hl = cur();
    const input = (e.target as HTMLFormElement).querySelector('input') as HTMLInputElement;
    void hl.watchAddress(input.value, others(hl)).catch(err => toast(tx('tradeUi.addressRejected'), message(err)));
  });
  el.body.addEventListener('change', e => {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    if (t.name === 'riskAck') {
      // Pas de nouveau rendu (la case garde le focus) : seul le bouton « Continuer » suit la case.
      riskChecked = (t as HTMLInputElement).checked;
      const go = el.body.querySelector<HTMLButtonElement>('button[data-act="risk-accept"]');
      if (go) go.disabled = !riskChecked;
      return;
    }
    if (t.name === 'oneClick') {
      const box = t as HTMLInputElement;
      if (!box.checked) {
        oneClick = false;
        oc.saveOneClick(false);
        return render();
      }
      box.checked = false;
      void enableOneClick(cur());
      return;
    }
    if (t.name === 'scDist') {
      scale.dist = t.value === 'low' ? 'low' : t.value === 'high' ? 'high' : 'linear';
      return paint();
    }
    if (t.name === 'twReduce') {
      twapForm.reduce = (t as HTMLInputElement).checked;
      return;
    }
    if (t.name === 'twRand') {
      twapForm.randomize = (t as HTMLInputElement).checked;
      return;
    }
    if (t.name === 'maxOrder') {
      maxOrder = calc.maxOrderInput(t.value);
      t.value = maxOrder === null ? '' : String(maxOrder);
      try {
        if (maxOrder === null) localStorage.removeItem(MAX_ORDER_KEY);
        else localStorage.setItem(MAX_ORDER_KEY, String(maxOrder));
      } catch {
        /* stockage indisponible : le plafond vaut pour cette session */
      }
      return refreshTicket();
    }
    if (t.name === 'reduce' || t.name === 'tpsl') {
      ticket[t.name] = (t as HTMLInputElement).checked;
      saveTicket();
      return render();
    }
    const risk = t.name === 'riskPct' ? calc.riskPctInput(t.value) : null;
    if (risk !== null) ticket.riskPct = risk;
    else if (t.name === 'lev') ticket.leverage = calc.leverageInput(t.value, cur().state.maxLeverage);
    else if (t.name === 'mode') ticket.cross = cur().state.onlyIsolated ? false : t.value === 'cross';
    else return refreshTicket();
    saveTicket();
    render();
  });
  // Saisie en direct : taille, curseur, pourcentage et prix se suivent sans redessiner la carte.
  el.body.addEventListener('input', e => {
    const t = e.target as HTMLInputElement;
    const hl = cur();
    const price = calc.priceInput;
    if (t.name === 'pct' || t.name === 'pctBox') return setPct(+t.value, t.name === 'pctBox' ? 'pctBox' : undefined);
    if (t.name === 'size') {
      const v = calc.parseSize(t.value);
      if (v === null) return;
      calc.setSize(ticket, v, refPrice(hl));
      saveTicket();
      return refreshTicket('size');
    }
    if (t.name === 'scLow' || t.name === 'scHigh') {
      scale[t.name === 'scLow' ? 'low' : 'high'] = price(t.value);
      return paint();
    }
    if (t.name === 'scUsdc' || t.name === 'scCount') {
      scale[t.name === 'scUsdc' ? 'usdc' : 'count'] = Number(t.value);
      return paint();
    }
    if (t.name === 'twUsdc' || t.name === 'twMin') {
      twapForm[t.name === 'twUsdc' ? 'usdc' : 'minutes'] = Number(t.value);
      return;
    }
    if (t.name === 'limitPx') ticket.limitPx = price(t.value);
    else if (t.name === 'sl') ticket.sl = price(t.value);
    else if (t.name === 'tp') ticket.tp = price(t.value);
    else return;
    refreshTicket(t.name);
  });
  // Molette sur la taille, le curseur, le pourcentage, le levier et les prix (Maj : pas plus grand).
  el.body.addEventListener(
    'wheel',
    e => {
      const t = e.target as HTMLInputElement;
      if (
        !t.matches?.(
          '.hl-ticket input[name="pct"], .hl-ticket input[name="pctBox"], .hl-ticket input[name="size"], .hl-ticket input[name="lev"], .hl-ticket input[name="limitPx"], .hl-ticket input[name="tp"], .hl-ticket input[name="sl"]',
        )
      )
        return;
      // Seulement sur le champ en cours de saisie : faire défiler le panneau au-dessus du ticket ne doit changer ni
      // une taille, ni un prix, ni un stop.
      if (document.activeElement !== t) return;
      e.preventDefault();
      const d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (!d) return;
      // Un cran de molette vaut environ 100 px (une seule rafale peut en porter plusieurs) ; pavé tactile : 1 pas.
      wheelStep(
        t,
        d < 0,
        e.shiftKey,
        e.deltaMode === 1 ? Math.max(1, Math.round(Math.abs(d) / 3)) : Math.max(1, Math.round(Math.abs(d) / 100)),
      );
    },
    { passive: false },
  );
  // Raccourcis de scalping (MAJ-0021) : seulement en One-Click, jamais pendant une saisie, ni avec une fenêtre ou une
  // liste ouverte (OPEN_OVERLAY), ni dans la vue Portefeuille. Capture : ils passent avant les raccourcis Alt+lettre des
  // outils de tracé.
  window.addEventListener(
    'keydown',
    e => {
      const blocked =
        !!document.querySelector(OPEN_OVERLAY) ||
        document.body.dataset.view === 'account' ||
        document.documentElement.dataset.replay === 'true';
      const k = oc.shortcutOf(e, { enabled: oneClick, blocked, active: document.activeElement });
      if (!k) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const hl = cur();
      const coin = activeTradingCoin();
      if (!coin) return;
      if (!hl.state.trading) return toast(tx('tradeUi.shortcut'), tx('tradeUi.shortcutDisabled'));
      if (k === 'buy' || k === 'sell') void openEntry(hl, coin, k === 'buy', undefined, true, true);
      else if (k === 'flatten') {
        if (!hl.state.position) return toast(tx('tradeUi.shortcut'), tx('tradeUi.shortcutNoPosition', { coin: coin }));
        void closePosition(hl, coin, 1, true);
      } else {
        toast(tx('tradeUi.cancelEntryOrders'), tx('tradeUi.queuedCancel'));
        void run(hl, tx('tradeUi.cancelEntryOrders'), async () => {
          const n = await hl.cancelEntries(coin);
          return n ? tx('tradeUi.entryOrdersCanceled', { n: n }) : tx('tradeUi.noEntryToCancel');
        });
      }
    },
    true,
  );
  /** Entrées du menu du clic droit au prix visé, pour le compte de l'onglet choisi. */
  function buildMenu(price: number, line?: TradeLine | null): TradeMenuItem[] {
    // Actif du graphique actif à l'ouverture du menu : chaque entrée le porte jusqu'à l'envoi (revérifié à chaque étape).
    const coin = activeTradingCoin();
    if (!coin) return [];
    if (gate.frozen)
      return [
        {
          label: tx('tradeUi.assetSwitchInProgress2'),
          icon: html`<path d="M12 8v4M12 16h.01" />`,
          disabled: true,
          run: () => {},
        },
      ];
    // Clic droit sur la ligne d'un ordre : l'annuler, pour le compte qui le porte (pas forcément l'onglet choisi).
    const hit = line ? lineOrder(line) : null;
    const cancel: TradeMenuItem[] =
      hit && hit.hl.state.trading
        ? [
            {
              label: `${prefix(hit.hl)}${tx('tradeUi.cancelLabelAtPrice', { label: hit.o.label, price: f.tradePrice(hit.o.price) })}`,
              icon: html`<path d="M6 6l12 12M18 6L6 18" />`,
              danger: true,
              run: () => void cancelOrder(hit.hl, line?.coin ?? coin, hit.o),
            },
          ]
        : [];
    const hl = cur();
    const s = hl.state;
    const p = roundStep(price);
    const items: TradeMenuItem[] = [...cancel];
    if (s.trading) {
      const pre = prefix(hl);
      const extra = tpOf() || slOf() ? ` ${tx('tradeUi.ticketTpSl')}` : '';
      items.push(
        {
          label: `${pre}${tx('tradeUi.limitBuyAtPrice', { price: f.tradePrice(p) })}${extra}${oneClick ? ' · One-Click' : ''}`,
          icon: html`<path d="M12 19V5M6 11l6-6 6 6" />`,
          run: () => void openEntry(hl, coin, true, p, oneClick),
        },
        {
          label: `${pre}${tx('tradeUi.limitSellAtPrice', { price: f.tradePrice(p) })}${extra}${oneClick ? ' · One-Click' : ''}`,
          icon: html`<path d="M12 5v14M6 13l6 6 6-6" />`,
          run: () => void openEntry(hl, coin, false, p, oneClick),
        },
      );
      if (deskMode === 'scale') {
        const edge = (k: 'low' | 'high') => () => {
          scale[k] = p;
          if (scale.low !== null && scale.high !== null && scale.low > scale.high) [scale.low, scale.high] = [scale.high, scale.low];
          render();
          toast(
            'Scale',
            tx('tradeUi.scaleEdge', {
              edge: k === 'low' ? tx('tradeUi.scaleLow').trim() : tx('tradeUi.scaleHigh').trim(),
              price: f.tradePrice(p),
            }),
          );
        };
        items.push(
          { label: tx('tradeUi.lowEdge', { price: f.tradePrice(p) }), icon: html`<path d="M4 17h16M4 12h10" />`, run: edge('low') },
          { label: tx('tradeUi.highEdge', { price: f.tradePrice(p) }), icon: html`<path d="M4 7h16M4 12h10" />`, run: edge('high') },
        );
      }
      // Sans position : le prix visé peut remplir le ticket (stop, objectif) avant l'entrée.
      if (!s.position) {
        const fill = (k: 'sl' | 'tp', what: string) => () => {
          ticket[k] = p;
          ticket.tpsl = true;
          ticket.reduce = false;
          render();
          toast(tx('tradeUi.ticket'), tx('tradeUi.whatAtPrice', { what, price: f.tradePrice(p) }));
        };
        items.push(
          {
            label: tx('tradeUi.ticketStopLossAt', { price: f.tradePrice(p) }),
            icon: html`<path d="M4 7h16M4 12h10M4 17h6" />`,
            run: fill('sl', tx('tradeUi.stopLoss')),
          },
          {
            label: tx('tradeUi.ticketTakeProfitAt', { price: f.tradePrice(p) }),
            icon: html`<path d="M4 7h16M4 12h10M4 17h6" />`,
            run: fill('tp', tx('tradeUi.takeProfit')),
          },
        );
      }
    }
    // Take profit et stop loss pour chaque compte qui a une position, pas seulement celui de l'onglet choisi.
    const none = () => {};
    for (const a of [hl, ...accounts.filter(x => x !== hl)]) {
      const pos = a.state.position;
      if (!pos || !a.state.address) continue;
      const pre = prefix(a);
      const long = pos.size > 0;
      if (!a.state.trading) {
        items.push({
          label: `${pre}${tx('tradeUi.takeProfitStopLoss')}`,
          icon: html`<path d="M5 12l5 5L20 7" />`,
          disabled: true,
          run: none,
        });
        continue;
      }
      // TP / SL contrôlés sur le mark price, qui les déclenche chez Hyperliquid (23/11/2026) ; le milieu en repli.
      const mid = a.triggerPrice();
      if (!mid) {
        items.push({
          label: `${pre}${tx('tradeUi.takeProfitHyperliquidPrice')}`,
          icon: html`<path d="M5 12l5 5L20 7" />`,
          disabled: true,
          run: none,
        });
        continue;
      }
      const tpOk = !checkTrigger(long, 'tp', p, mid);
      const split = a.tpSplit();
      const TP_ICON = html`<path d="M5 12l5 5L20 7" />`;
      if (!tpOk)
        items.push({
          label: `${pre}${long ? tx('tradeUi.tpRightClickAboveLong', { price: f.tradePrice(mid) }) : tx('tradeUi.tpRightClickBelowShort', { price: f.tradePrice(mid) })}`,
          icon: TP_ICON,
          disabled: true,
          run: none,
        });
      else {
        items.push(
          split.fullSize > 0
            ? {
                label: `${pre}${split.partialSize > 0 ? tx('tradeUi.limitTpForThe', { price: f.tradePrice(p) }) : tx('tradeUi.fullLimitTpAt', { price: f.tradePrice(p) })}${split.full ? ` ${tx('tradeUi.movesTheCurrentOne')}` : ''}`,
                icon: TP_ICON,
                run: () => void protect(a, coin, 'tp', p),
              }
            : { label: `${pre}${tx('tradeUi.fullTpPartialTps')}`, icon: TP_ICON, disabled: true, run: none },
        );
        const k = 10 ** a.szDecimals;
        const room = Math.floor((Math.abs(pos.size) - split.partialSize) * k + 1e-6) / k;
        if (room > 0)
          for (const share of [0.25, 0.33, 0.5])
            items.push({
              label: `${pre}${tx('tradeUi.partialTpPctAt', { pct: String(Math.round(share * 100)), price: f.tradePrice(p) })}`,
              icon: TP_ICON,
              run: () => void partialTp(a, coin, p, share),
            });
      }
      if (!checkTrigger(long, 'sl', p, mid))
        items.push({
          label: `${pre}${tx('tradeUi.stopLossAtPrice', { price: f.tradePrice(p) })}`,
          icon: html`<path d="M6 6l12 12M18 6L6 18" />`,
          danger: true,
          run: () => void protect(a, coin, 'sl', p),
        });
    }
    return items;
  }

  let externalFreeze = false;
  let targetGen = 0;

  function applyTargetCoin(coin: string): void {
    for (const hl of accounts) void hl.setCoin(coin);
    // Ticket : repasse en USDC (une quantité saisie en unités de l'ancien actif n'a plus de sens), prix vidés.
    if (ticket.unit !== 'usdc') ticket.unit = 'usdc';
    ticket.qty = null;
    ticket.limitPx = ticket.tp = ticket.sl = null;
    ticket.reduce = false;
    scale.low = scale.high = null;
    saveTicket();
  }

  function syncTradingTarget(coinChanged: boolean): void {
    if (externalFreeze) return;
    const nextCoin = activeTradingCoin() ?? '';
    if (!coinChanged && accounts.every(a => a.coin === nextCoin)) {
      render();
      return;
    }
    const gen = ++targetGen;
    confirmBox.cancelOpen();
    if (!gate.busy && accounts.every(a => a.idle)) {
      applyTargetCoin(nextCoin);
      render();
      return;
    }
    void gate.drain(accounts).then(() => {
      if (gen !== targetGen || externalFreeze) return;
      applyTargetCoin(activeTradingCoin() ?? '');
      gate.resume(accounts);
      render();
    });
  }

  onActiveTradeChart(({ coinChanged }) => syncTradingTarget(coinChanged));

  // TWAP actifs (MAJ-0021) : relus toutes les 20 s pour chaque compte suivi, onglet visible ; un échec est retenté au tour suivant.
  window.setInterval(() => {
    if (document.hidden) return;
    for (const a of accounts) if (a.state.address) void a.refreshTwaps().catch(() => {});
  }, 20_000);
  render();

  return {
    menu: buildMenu,

    freeze() {
      externalFreeze = true;
      gate.frozen = true;
      confirmBox.cancelOpen();
      render();
    },

    drain: () => gate.drain(accounts),

    switched() {
      externalFreeze = false;
      targetGen++;
      applyTargetCoin(activeTradingCoin() ?? '');
      gate.resume(accounts);
      render();
    },

    resume() {
      externalFreeze = false;
      gate.resume(accounts);
      render();
    },
  };
}
