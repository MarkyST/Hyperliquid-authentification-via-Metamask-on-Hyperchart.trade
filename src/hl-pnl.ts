// Résultat d'une sortie (TP / SL), sans aucune dépendance d'exécution : `trade-switch.ts` (lignes du graphique, donc
// chargé au démarrage par `ui/mini-chart.ts`) l'importe sans tirer viem ni le SDK Hyperliquid (audit H-05 du 06/12/2026).
// `hl-wires.ts` (et par lui `hyperliquid.ts`) le réexporte : les autres modules gardent leurs imports.
import type { HlOrder, HlPosition } from './hl-types';

/**
 * Résultat d'un take profit ou d'un stop loss exécuté au prix `at`, hors frais : (prix − entrée) × taille signée,
 * sur la part qu'il ferme (toute la position pour un TP / SL de position). null pour un autre ordre.
 */
export function exitPnl(
  position: Pick<HlPosition, 'size' | 'entry'> | null,
  order: Pick<HlOrder, 'kind' | 'position' | 'size'>,
  at: number,
): number | null {
  if (!position || (order.kind !== 'tp' && order.kind !== 'sl')) return null;
  const size = order.position ? Math.abs(position.size) : Math.min(order.size, Math.abs(position.size));
  return (at - position.entry) * Math.sign(position.size) * size;
}
