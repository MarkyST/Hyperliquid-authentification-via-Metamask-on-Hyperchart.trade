import { SETTINGS_KEY } from './storage-keys';

/** Synchronise les balises `theme-color` (avec `--panel`) et la barre d'état iOS PWA avec le thème actif. */
export function syncBrowserChromeTheme(theme: 'light' | 'dark'): void {
  if (typeof document === 'undefined') return;
  const fallback = theme === 'light' ? '#ffffff' : '#141a28';
  let bar = fallback;
  try {
    const cssPanel = getComputedStyle(document.documentElement).getPropertyValue('--panel').trim();
    if (cssPanel) bar = cssPanel;
  } catch {
    /* hors navigateur */
  }
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach(m => {
    m.content = bar;
  });
  const status = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (status) status.content = theme === 'light' ? 'default' : 'black-translucent';
}

/** Thème choisi dans l'application (réglages du navigateur), appliqué aux pages hors graphique : connexion, compte. */
export function applyStoredTheme(): void {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as { theme?: unknown } | null;
    if (s?.theme === 'light' || s?.theme === 'dark') {
      document.documentElement.dataset.theme = s.theme;
      syncBrowserChromeTheme(s.theme);
    }
  } catch {
    /* réglages illisibles : thème par défaut */
  }
}

/** Échappe un texte destiné à du HTML (défini avec le gabarit sûr `html`, safe-html.ts). */
export { esc } from './safe-html';

/**
 * Site public, version française (mentions légales, confidentialité, questions fréquentes) : l'application est en
 * français. Un lien vers la racine mènerait à la version anglaise, la règle de langue du site prenant le référent
 * app.hyperchart.trade pour un visiteur ayant choisi l'anglais (audit du 22/11/2026, Q-13). Sans barre finale :
 * chaque usage ajoute son chemin, terminé par « / » comme les adresses du site.
 */
export const SITE = 'https://hyperchart.trade/fr';
