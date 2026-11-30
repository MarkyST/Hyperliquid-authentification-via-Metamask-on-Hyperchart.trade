import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage } from './test-support/fake-socket';
import { OWNER_ADDRESS } from './test-support/typed-signer';
import { checkConfirmedPosition, Hyperliquid, PositionChangedError, type HlPosition } from './hyperliquid';

/**
 * Audit du code portefeuille (30/11/2026), correction 3 : ce qui est confirmé est ce qui est envoyé. Une entrée porte
 * la position vue à la confirmation (`expectedPosition`) ; si elle a changé d'ici l'envoi, rien ne part (ni levier, ni
 * ordre). Montage du compte comme trade-safety.test.ts : échange et lectures simulés, aucun réseau.
 */

const ASSET = { coin: 'BTC', index: 0, szDecimals: 5, maxLeverage: 40 };
const LEV = { leverage: 10, cross: false };
const FILLED = {
  status: 'ok',
  response: { type: 'order', data: { statuses: [{ filled: { totalSz: '0.001', avgPx: '100000', oid: 1 } }] } },
};

/** Position d'Hyperliquid (clearinghouseState) de taille signée `szi`. */
const wirePosition = (szi: string) => ({
  coin: 'BTC',
  szi,
  entryPx: '90000',
  liquidationPx: null,
  unrealizedPnl: '0',
  returnOnEquity: '0',
  leverage: { type: 'cross', value: 5 },
  marginUsed: '100',
  positionValue: '900',
});

/** Position telle que le flux l'a déjà apportée dans l'état. */
const statePosition = (size: number): HlPosition => ({
  size,
  entry: 90_000,
  liquidation: null,
  pnl: 0,
  roe: 0,
  leverage: 5,
  cross: true,
  margin: 100,
  value: 900,
});

/**
 * Compte prêt à trader. `relu` : position que renvoie la relecture HTTP (`fresh`, chemin marché) ; `flux` : position
 * déjà dans l'état (chemins limite et « réduire seulement »). `calls` note les effets chez Hyperliquid et les relectures.
 */
function account(o: { relu?: string | null; flux?: number | null } = {}) {
  vi.stubGlobal('localStorage', memoryStorage());
  const calls: string[] = [];
  const updateLeverage = vi.fn(async (_p: unknown) => void calls.push('levier'));
  const order = vi.fn(async (_p: unknown) => (calls.push('ordre'), FILLED));
  const hl = new Hyperliquid(() => {});
  const h = hl as unknown as Record<string, unknown>;
  h.exchange = { order, updateLeverage };
  h.asset = ASSET;
  h.info = {
    clearinghouseState: async () => (
      calls.push('relecture'),
      {
        marginSummary: { accountValue: '1000' },
        withdrawable: '1000',
        assetPositions: o.relu ? [{ position: wirePosition(o.relu) }] : [],
      }
    ),
    frontendOpenOrders: async () => [],
    allMids: async () => ({ BTC: '100000' }),
  };
  h.lookupDelayMs = 0;
  hl.state.address = OWNER_ADDRESS;
  hl.state.mid = 100_000;
  hl.state.position = o.flux ? statePosition(o.flux) : null;
  hl.state.trade = { avail: [1000, 1000], maxSz: [1, 1], leverage: 3, cross: true };
  h.midAt = Date.now();
  return { hl, calls, order, updateLeverage };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('enterNow : position changée depuis la confirmation (PositionChangedError)', () => {
  const market = { expectedMid: 100_000, leverage: LEV };
  const limit = { price: 99_000, leverage: LEV };

  it('au marché : position apparue, disparue ou changée après la relecture → rien n’est envoyé', async () => {
    for (const [relu, expected] of [
      ['0.01', 0],
      [null, 0.01],
      ['0.02', 0.01],
      ['-0.01', 0.01],
    ] as const) {
      const a = account({ relu });
      await expect(a.hl.enter('BTC', true, 0.001, { ...market, expectedPosition: expected })).rejects.toBeInstanceOf(PositionChangedError);
      // La relecture a eu lieu, mais ni changement de levier ni ordre.
      expect(a.calls).toEqual(['relecture']);
      expect(a.updateLeverage).not.toHaveBeenCalled();
      expect(a.order).not.toHaveBeenCalled();
    }
  });

  it('au marché : position identique (ou à moins d’un demi-pas) → envoyé comme avant', async () => {
    const same = account({ relu: '0.01' });
    await same.hl.enter('BTC', true, 0.001, { ...market, expectedPosition: 0.01 });
    expect(same.order).toHaveBeenCalledTimes(1);
    const none = account();
    await none.hl.enter('BTC', true, 0.001, { ...market, expectedPosition: 0 });
    expect(none.calls).toEqual(['relecture', 'levier', 'ordre']);
    const close = account({ relu: '0.01' });
    await close.hl.enter('BTC', true, 0.001, { ...market, expectedPosition: 0.010004 });
    expect(close.order).toHaveBeenCalledTimes(1);
  });

  it('en limite : comparée à la position du flux, sans relecture ; refus avant levier et ordre', async () => {
    for (const [flux, expected] of [
      [0.01, 0],
      [null, 0.01],
      [0.02, 0.01],
    ] as const) {
      const a = account({ flux });
      await expect(a.hl.enter('BTC', true, 0.001, { ...limit, expectedPosition: expected })).rejects.toBeInstanceOf(PositionChangedError);
      expect(a.calls).toEqual([]);
    }
    const same = account({ flux: 0.01 });
    await same.hl.enter('BTC', true, 0.001, { ...limit, expectedPosition: 0.01 });
    expect(same.order).toHaveBeenCalledTimes(1);
    const none = account();
    await none.hl.enter('BTC', true, 0.001, { ...limit, expectedPosition: 0 });
    expect(none.calls).toEqual(['levier', 'ordre']);
  });

  it('« réduire seulement », en limite comme au marché : comparée à l’état courant, avant toute relecture', async () => {
    const lim = account({ flux: 0.02, relu: '0.02' });
    await expect(lim.hl.enter('BTC', false, 0.001, { price: 101_000, reduce: true, expectedPosition: 0.01 })).rejects.toBeInstanceOf(
      PositionChangedError,
    );
    expect(lim.calls).toEqual([]);
    const mkt = account({ flux: 0.02, relu: '0.02' });
    await expect(mkt.hl.enter('BTC', false, 0.001, { reduce: true, expectedMid: 100_000, expectedPosition: 0.01 })).rejects.toBeInstanceOf(
      PositionChangedError,
    );
    expect(mkt.calls).toEqual([]);
    const ok = account({ flux: 0.01, relu: '0.01' });
    await ok.hl.enter('BTC', false, 0.001, { reduce: true, expectedMid: 100_000, expectedPosition: 0.01 });
    expect(ok.order).toHaveBeenCalledTimes(1);
  });

  it('sans position confirmée (champ absent ou null) : aucun contrôle, comportement d’avant', async () => {
    const m = account({ relu: '0.05' });
    await m.hl.enter('BTC', true, 0.001, market);
    expect(m.order).toHaveBeenCalledTimes(1);
    const l = account({ flux: 0.05 });
    await l.hl.enter('BTC', true, 0.001, { ...limit, expectedPosition: null });
    expect(l.order).toHaveBeenCalledTimes(1);
  });

  it('message lisible : avant → maintenant, rien n’a été envoyé', () => {
    expect(() => checkConfirmedPosition(0, 0.01, 5)).toThrow(
      /La position a changé depuis la confirmation \(0 → \+0,01\) : rien n’a été envoyé/,
    );
    expect(() => checkConfirmedPosition(0.01, 0.010004, 5)).not.toThrow();
    expect(() => checkConfirmedPosition(0.01, 0.010006, 5)).toThrow(PositionChangedError);
    expect(() => checkConfirmedPosition(undefined, 1, 5)).not.toThrow();
  });
});

describe('trade-ui.ts : l’envoi ne lit que ce qui a été confirmé (contrôle statique)', () => {
  const src = readFileSync(new URL('./trade-ui.ts', import.meta.url), 'utf8');
  /** Corps d'une fonction de trade-ui.ts, de sa déclaration à la suivante. */
  const body = (name: string) => {
    const start = src.indexOf(`async function ${name}(`);
    expect(start).toBeGreaterThan(0);
    const next = src.indexOf('\n  async function ', start + 1);
    return src.slice(start, next < 0 ? undefined : next);
  };

  it('openEntry : réduire seulement, levier et position viennent de l’objet préparé ; One-Click jamais pour un ordre croisant', () => {
    const f = body('openEntry');
    const after = f.slice(f.indexOf('await confirm(hl, d)'));
    expect(after).not.toMatch(/ticket\.(reduce|leverage|cross)\b/);
    expect(f).toMatch(/const \{[^}]*\breduce\b[^}]*\bleverage\b[^}]*\bexpectedPosition\b[^}]*\} = d;/);
    expect(f).toMatch(/expectedPosition,/);
    expect(f).toMatch(/calc\.skipConfirmation\(quick, d\.crossing\)/);
    expect(f).not.toMatch(/quick \|\| \(await confirm/);
  });

  it('moveOrder : un ordre limite lâché de l’autre côté du marché est toujours confirmé', () => {
    const f = body('moveOrder');
    expect(f).toMatch(/calc\.skipConfirmation\(quick, o\.kind === 'limit' && calc\.limitCrosses\(o\.buy, price, hl\.state\.mid\)\)/);
    expect(f).not.toMatch(/quick \|\| \(await confirm/);
  });

  it('submitTwap : durée et options figées avant la confirmation', () => {
    const f = body('submitTwap');
    const after = f.slice(f.indexOf('await confirm(hl, tw)'));
    expect(after).not.toMatch(/twapForm\./);
  });

  it('PositionChangedError est traitée comme PriceMovedError (refus avant tout envoi)', () => {
    expect(src).toMatch(/err instanceof PriceMovedError \|\| err instanceof PositionChangedError/);
  });
});
