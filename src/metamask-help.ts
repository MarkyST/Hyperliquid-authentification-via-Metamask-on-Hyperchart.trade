/**
 * Bouton « Connecter MetaMask » et son aide, communs à la carte provisoire (main.ts, avant le chargement du module
 * de trading) et à la carte réelle (trade-ui.ts). L'infobulle (tooltip.ts) reprend le `title` au survol ; le « ? »
 * mène à la question de la FAQ du site, qui sert aussi sur mobile, où il n'y a pas de survol.
 */
import { html, type SafeHtml } from './safe-html';
import { SITE } from './theme';
import { isMobileWalletEnv, metamaskDeepLink, provider } from './wallet-provider';
import { t } from './i18n';

const metamaskHelp = (): string => t('metamaskHelp.connectingMetamaskOnlyGives');

/** Question de la FAQ, sur la version française du site (Q-13). */
export const METAMASK_FAQ = `${SITE}/#metamask`;

export function connectButton(disabled = false): SafeHtml {
  const help = metamaskHelp();
  const mobileNoWallet = isMobileWalletEnv() && !provider();
  if (mobileNoWallet) {
    return html`<a class="primary hl-mm-deeplink" href="${metamaskDeepLink()}" rel="noopener">${t('mobile.openInMetamask')}</a>
      <a class="hl-help" href="${METAMASK_FAQ}" target="_blank" rel="noopener" title="${help}" aria-label="${t('metamaskHelp.metamaskConnectionSecurityFaq')}">?</a>
      <p class="note hl-mm-mobile-note">${t('mobile.metamaskMobileHint')}</p>`;
  }
  return html`<button type="button" class="primary" data-act="connect" title="${help}" ${disabled && html`disabled`}>${t('metamaskHelp.connectMetamask')}</button>
    <a class="hl-help" href="${METAMASK_FAQ}" target="_blank" rel="noopener" title="${help}" aria-label="${t('metamaskHelp.metamaskConnectionSecurityFaq')}">?</a>`;
}

/**
 * Avertissement de risque montré à la première activation du trading, à cocher une fois par appareil (23/11/2026,
 * partie Application de docs/AUDIT-PASSAGE-A-L-ECHELLE-2026-11-23.md : aucun avertissement à l'activation). Le choix
 * est retenu dans le stockage local (`RISK_ACK_KEY`) ; `trade-ui.ts` l'affiche et le retient.
 */
export const RISK_ACK_KEY = 'strate:hl-risk-ack';

const riskWarning = (): string[] => [
  t('metamaskHelp.tradingPerpetualContractsCarries'),
  t('metamaskHelp.hyperchartIsAnInterface'),
  t('metamaskHelp.onlyCommitAmountsYou'),
];

/** Encart de l'avertissement, avec sa case à cocher : le bouton « Continuer » ne s'active qu'une fois la case cochée. */
export function riskNotice(checked = false): SafeHtml {
  return html`<div class="hl-partner hl-risk" role="group" aria-labelledby="hl-risk-title">
    <p id="hl-risk-title"><b>${t('metamaskHelp.beforeEnablingTrading')}</b></p>
    ${riskWarning().map(p => html`<p>${p}</p>`)}
    <label class="hl-risk-ack"><input type="checkbox" name="riskAck" ${checked && html`checked`} /> ${t('metamaskHelp.iHaveReadAnd')}</label>
    <div class="hl-acts small"><button type="button" class="primary" data-act="risk-accept" ${!checked && html`disabled`}>${t('metamaskHelp.continueToSigning')}</button><button type="button" data-act="risk-cancel">${t('metamaskHelp.cancel')}</button></div>
  </div>`;
}
