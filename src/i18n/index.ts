// Langue de l'interface (anglais par défaut, français) : choix, textes, formats Intl, HTML statique.
// Valeur initiale à l'évaluation du module, relue par initLocale() dans boot.ts juste après boot() (réglages du compte).
import { SETTINGS_KEY } from '../storage-keys';
import { en, type Key } from './en';
import { fr } from './fr';

export type Locale = 'en' | 'fr';
export type { Key };
const DICTS: Record<Locale, Record<Key, string>> = { en, fr };

/** Préférence enregistrée, sinon première langue du navigateur : fr* → fr, tout le reste → en. */
export function pickLocale(saved: unknown, languages: readonly string[]): Locale {
  if (saved === 'en' || saved === 'fr') return saved;
  return (languages[0] ?? '').toLowerCase().startsWith('fr') ? 'fr' : 'en';
}

function savedLang(): unknown {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return undefined;
    const s: unknown = JSON.parse(raw);
    return s && typeof s === 'object' ? (s as { lang?: unknown }).lang : undefined;
  } catch {
    return undefined;
  }
}

function browserLangs(): readonly string[] {
  try {
    if (typeof navigator === 'undefined') return [];
    return navigator.languages?.length ? navigator.languages : [navigator.language ?? ''];
  } catch {
    return [];
  }
}

export const detectLocale = (): Locale => pickLocale(savedLang(), browserLangs());

let current: Locale = detectLocale();
let early = false;
let earlyCalls = 0;
export const getLocale = (): Locale => current;
export function setLocale(l: Locale): void {
  current = l;
}
/** boot.ts, juste après boot() : relit la langue (réglages du compte compris). Rend la langue retenue. */
export function initLocale(): Locale {
  early = false;
  current = detectLocale();
  return current;
}
/** Test T13 : compte les t() appelés pendant le chargement des modules qui précèdent boot(). */
export function beginEarlyPhase(): void {
  early = true;
  earlyCalls = 0;
}
export const earlyCallCount = (): number => earlyCalls;
export const intlLocale = (): string => (current === 'fr' ? 'fr-FR' : 'en-US');
export const isKey = (k: string): k is Key => Object.hasOwn(en, k);

/** Texte de la langue active ; `{nom}` est remplacé par `params.nom` (texte brut, échappé par html``). */
export function t(key: Key, params?: Readonly<Record<string, string | number>>): string {
  if (early) earlyCalls++;
  const s = DICTS[current][key];
  if (!params) return s;
  return s.replace(/\{(\w+)\}/g, (m, n: string) => (Object.hasOwn(params, n) ? String(params[n]) : m));
}

const ATTRS = ['title', 'aria-label', 'placeholder', 'alt'] as const;
/** Textes statiques du HTML : data-i18n (textContent) et data-i18n-<attribut> (setAttribute). Aucun HTML écrit. */
export function applyStatic(root: ParentNode): void {
  for (const el of root.querySelectorAll<HTMLElement>('[data-i18n]')) {
    const k = el.getAttribute('data-i18n');
    if (k && isKey(k)) el.textContent = t(k);
  }
  for (const a of ATTRS) {
    for (const el of root.querySelectorAll<HTMLElement>(`[data-i18n-${a}]`)) {
      const k = el.getAttribute(`data-i18n-${a}`);
      if (k && isKey(k)) el.setAttribute(a, t(k));
    }
  }
  if (root instanceof Document) root.documentElement.lang = current;
}
