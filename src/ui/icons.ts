// Icônes de l'interface du graphique (tracés SVG en 24 × 24), partagées par les menus, la légende et les notifications.
// Fragments sûrs (safe-html.ts) : ils s'imbriquent tels quels dans un gabarit `html`.
import { html, type SafeHtml } from '../safe-html';

export const svg = (body: SafeHtml) => html`<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;

export const EYE = html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/></svg>`;
export const EYE_OFF = html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18M10.6 6.1A10.6 10.6 0 0 1 12 6c6.4 0 10 6 10 6a17 17 0 0 1-3.2 3.9M6.4 7.6A17 17 0 0 0 2 12s3.6 6 10 6a10 10 0 0 0 3.4-.6"/></svg>`;
export const GEAR = html`<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M4.2 7.5l2.1 1.2M17.7 15.3l2.1 1.2M4.2 16.5l2.1-1.2M17.7 8.7l2.1-1.2"/></svg>`;
export const CROSS = html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>`;

export const USER_ICON = html`<circle cx="12" cy="8.5" r="3.5" /><path d="M5 19.5c1.2-3.3 3.9-5 7-5s5.8 1.7 7 5" />`;
export const BELL_ICON = html`<path d="M6 16.5V11a6 6 0 1 1 12 0v5.5l1.5 1.5h-15z" /><path d="M10 20.5a2 2 0 0 0 4 0" />`;
/** Aimant faible (contour, pôles marqués) et aimant fort (pôles pleins), comme les deux icônes de TradingView. */
export const MAGNET_WEAK_ICON = html`<path d="M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4z" /><path d="M6 8h4M14 8h4" />`;
export const MAGNET_STRONG_ICON = html`<path d="M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4z" /><path d="M6 4h4v4H6zM14 4h4v4h-4z" fill="currentColor" />`;
export const CAMERA_ICON = html`<path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.6l1.4-2h5l1.4 2h1.6A2.5 2.5 0 0 1 20 8.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5z" /><circle cx="12" cy="12.5" r="3.5" />`;
export const TRASH_ICON = html`<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" />`;
export const BARE_ICON = html`<rect x="3.5" y="5" width="17" height="14" rx="2" /><path d="M7 15l3-4 3 2 4-5" /><path d="M3 3l18 18" />`;
export const HL_ICON = html`<path d="M3 8h12M3 14h8" /><path d="M3 20h5" stroke-dasharray="2 2" /><path d="M14 13l7 7M21 13l-7 7" />`;
export const FOLD_ICON = html`<path d="M7 10l5 5 5-5" />`;
/** Cadenas fermé (tracé verrouillé) et ouvert (déverrouillé) : barre flottante et menu contextuel. */
export const LOCK_ICON = html`<rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" />`;
export const UNLOCK_ICON = html`<rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 7.6-1.7" />`;
/** Partage d'une carte P&L (cadre d'image et flèche sortante), boutons du panneau des positions et de la vue Compte. */
export const SHARE_ICON = html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4M8 8l4-4 4 4" /><path d="M7 11H5.5A1.5 1.5 0 0 0 4 12.5v6A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5v-6a1.5 1.5 0 0 0-1.5-1.5H17" /></svg>`;
