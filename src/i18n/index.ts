// Langue de l'interface (anglais par défaut, français) : choix, textes, formats Intl, HTML statique.
// Valeur initiale à l'évaluation du module, relue par initLocale() dans boot.ts juste après boot() (réglages du compte).
// Une seule langue téléchargée (audit H-06 du 06/12/2026) : chaque dictionnaire est un morceau à part, chargé à la
// demande. Le module attend celui de la langue détectée avant de se terminer (`await` de premier niveau) : tout module
// qui l'importe peut donc appeler t() dès son évaluation, comme avant.
import { SETTINGS_KEY } from '../storage-keys';
import type { Key } from './en';

export type Locale = 'en' | 'fr';
export type { Key };
type Dict = Readonly<Record<Key, string>>;

const LOADERS: Record<Locale, () => Promise<Dict>> = {
  en: () => import('./en').then(m => m.en),
  fr: () => import('./fr').then(m => m.fr),
};
const dicts: Partial<Record<Locale, Dict>> = {};
const loading = new Map<Locale, Promise<void>>();
/** Premier dictionnaire chargé : repli de t() tant que celui de la langue choisie n'est pas encore arrivé. */
let fallback: Dict | null = null;

/** Télécharge (une fois) le dictionnaire de `l`. Un échec est oublié : l'appel suivant réessaie. */
export function loadLocale(l: Locale): Promise<void> {
  if (dicts[l]) return Promise.resolve();
  let p = loading.get(l);
  if (!p) {
    p = LOADERS[l]().then(
      d => {
        dicts[l] = d;
        fallback ??= d;
        loading.delete(l);
      },
      (err: unknown) => {
        loading.delete(l);
        throw err;
      },
    );
    loading.set(l, p);
  }
  return p;
}
/** Langues déjà chargées (tests : une seule au démarrage). */
export const loadedLocales = (): Locale[] => (Object.keys(dicts) as Locale[]).sort();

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
await loadLocale(current).catch(() => loadLocale(current === 'fr' ? 'en' : 'fr'));
let early = false;
let earlyCalls = 0;
export const getLocale = (): Locale => current;
/** Change la langue active ; son dictionnaire est demandé s'il manque (attendre `localeReady()` avant d'afficher). */
export function setLocale(l: Locale): void {
  current = l;
  void loadLocale(l).catch(() => {});
}
/** boot.ts, juste après boot() : relit la langue (réglages du compte compris). Rend la langue retenue. */
export function initLocale(): Locale {
  early = false;
  setLocale(detectLocale());
  return current;
}
/** Dictionnaire de la langue active prêt (boot.ts l'attend après initLocale(), avant de traduire la page). */
export const localeReady = (): Promise<void> => loadLocale(current);
/** Test T13 : compte les t() appelés pendant le chargement des modules qui précèdent boot(). */
export function beginEarlyPhase(): void {
  early = true;
  earlyCalls = 0;
}
export const earlyCallCount = (): number => earlyCalls;
export const intlLocale = (): string => (current === 'fr' ? 'fr-FR' : 'en-US');
/** Dictionnaire de la langue active, sinon le premier chargé (les deux ont les mêmes clés : i18n.test.ts). */
const active = (): Dict => (dicts[current] ?? fallback)!;
export const isKey = (k: string): k is Key => Object.hasOwn(active(), k);

/** Texte de la langue active ; `{nom}` est remplacé par `params.nom` (texte brut, échappé par html``). */
export function t(key: Key, params?: Readonly<Record<string, string | number>>): string {
  if (early) earlyCalls++;
  const s = active()[key];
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
