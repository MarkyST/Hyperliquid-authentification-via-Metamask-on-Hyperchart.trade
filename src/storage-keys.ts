// Clés du stockage local lues ou écrites par plusieurs modules. Elles sont écrites une seule fois ici : une faute de
// frappe dans l'une des copies faisait lire une clé vide, sans erreur (réglages, compte ou session perdus en silence).
// Ces valeurs sont déjà chez les utilisateurs : les changer revient à oublier leurs données.

/** Réglages de l'application (unité de temps, thème, indicateurs…), synchronisés avec le compte. */
export const SETTINGS_KEY = 'strate.settings.v2';

/**
 * Comptes Hyperliquid (adresse suivie, clé de l'agent), un par emplacement ; la première clé est celle de l'ancien
 * compte unique, reprise telle quelle.
 */
export const HL_SLOT_KEYS: readonly string[] = ['strate:hyperliquid', 'strate:hyperliquid:2'];

/** Préférences de la vue Compte (adresse analysée, période, courbe, actif…). */
export const ACCOUNT_PREFS_KEY = 'strate:account-prefs';

/** État de la synchronisation avec le compte (adresse e-mail, version, changements pas encore envoyés). */
export const SYNC_STATE_KEY = 'strate:sync';

/**
 * Adresses reprises de l'ancienne vue Explorateur (retirée le 22/11/2026) : la vue Compte les propose toujours dans
 * sa liste des comptes suivis. Tableau JSON d'adresses (0x et 40 caractères hexadécimaux).
 */
export const ACCOUNT_FOLLOWED_KEY = 'strate:account-followed';

/**
 * Notes de l'actif (zone de notes par-dessus le graphique) : clé de base, suffixée par l'actif comme les tracés
 * (`strate.notes.v1@ETH` ; celle du BTC sans suffixe). Elles suivent le compte, comme les tracés (sync.ts).
 */
export const NOTES_BASE = 'strate.notes.v1';

/** Fenêtre des notes : position, taille et état ouvert ou fermé, propres à cet appareil (non synchronisés). */
export const NOTES_PANEL_KEY = 'strate:notes-panel';

/** Préférences de la modale de carte P&L (format, thème, affichage %, mème), propres à cet appareil. */
export const PNL_CARD_PREFS_KEY = 'strate:pnl-card-prefs';

/** Espaces de travail nommés (MAJ-0034) : liste, espace actif, réglages gardés des espaces ; synchronisés avec le compte. */
export const WORKSPACES_KEY = 'strate.workspaces.v1';

/** Espace par défaut (aucun espace enregistré ou valeur illisible). */
export const DEFAULT_WORKSPACE_ID = 'w-principal';

/** Listes personnelles d'actifs (Favoris et listes créées), synchronisées avec le compte et propres à chaque espace. */
export const WATCHLISTS_KEY = 'strate.watchlists.v1';

/** Clés propres à un espace de travail (jamais les tracés ni les notes : les alertes du serveur n'en dépendent pas). */
export const WORKSPACE_KEYS: readonly string[] = [SETTINGS_KEY, 'strate.chart-look.v1', WATCHLISTS_KEY];

/** Espace à ouvrir au prochain démarrage (bascule demandée juste avant le rechargement), propre à cet appareil. */
export const WORKSPACE_SWITCH_KEY = 'strate:workspace-switch';

/** Réglages tels que le serveur les connaît : base de la fusion sur conflit (MAJ-0034), propre à cet appareil. */
export const SYNC_BASE_KEY = 'strate:sync-base';

/** Version du compte remplacée lors d'une fusion, confirmée par un envoi réussi (restaurable), propre à cet appareil. */
export const SYNC_BACKUP_KEY = 'strate:sync-backup';

/** Version du compte gardée avant un renvoi après conflit, en attente de confirmation par le serveur. */
export const SYNC_BACKUP_PENDING_KEY = 'strate:sync-backup-pending';

/** Champs des réglages propres à l'écran : jamais envoyés au compte ni copiés dans un espace de travail. */
export const DEVICE_SETTINGS_FIELDS: readonly string[] = ['legend', 'sideHidden', 'folded', 'layout', 'minis'];

/**
 * Champs des réglages communs à tous les espaces de travail (langue, thème) : jamais copiés dans un espace ni repris
 * d'un espace à la bascule, mais synchronisés avec le compte (contrairement à DEVICE_SETTINGS_FIELDS).
 */
export const WORKSPACE_GLOBAL_FIELDS: readonly string[] = ['lang', 'theme'];

/**
 * Identifiant d'actif dans une clé par actif (`strate.notes.v1@XYZ:NVDA`, `strate.drawings.v1@HL-FLX:TSLA`) : même
 * format que validMiniCoin (layout-prefs.ts), actifs HIP-3 compris. Source d'une expression régulière, sans ancres.
 */
export const COIN_ID_PATTERN = '[A-Za-z0-9][A-Za-z0-9:_./-]{0,63}';
