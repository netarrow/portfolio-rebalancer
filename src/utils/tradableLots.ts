/**
 * Rounding to what can actually be bought or sold: whole shares, or whole lots
 * for a bond on the MOT. Shared by the Writeback plan (how many units a capex
 * keeps) and by the reassignments (how many units a move carries).
 */

/** One holding units are taken from. */
export interface LotItem {
    key: string;
    /** Exact units asked, before rounding. */
    units: number;
    /** Most units that can be taken. Taking them all is always possible. */
    max: number;
    /** Units of a lot; 0 = the holding trades in fractions, nothing to round. */
    lot: number;
    /** € each unit counts for (net of tax, or gross: the caller's choice). */
    unitValue: number;
    /** The quantities allowed are offset + n lots: completes a holder's fraction. */
    offset?: number;
}

const EPS = 1e-6;
const CENT = 0.0051;

/** Lots a position trades in: 0 when it is already held in fractions. */
export const tradableLot = (quantity: number, lot: number): number => {
    const n = quantity / lot;
    return Math.abs(n - Math.round(n)) < EPS ? lot : 0;
};

/** `units` up to the next whole lot. */
export const ceilToLot = (units: number, lot: number): number => lot > 0 ? Math.ceil(units / lot - EPS) * lot : units;

const floorAllowed = (i: LotItem, units: number): number => {
    if (units >= i.max - EPS) return i.max;
    if (!(i.lot > 0)) return Math.max(0, units);
    const offset = i.offset ?? 0;
    const n = Math.floor((units - offset) / i.lot + EPS);
    return n < 0 ? 0 : offset + n * i.lot;
};

const nextAllowed = (i: LotItem, units: number): number => {
    const offset = i.offset ?? 0;
    const n = Math.floor((units - offset) / i.lot + EPS) + 1;
    return Math.min(i.max, offset + Math.max(0, n) * i.lot);
};

/**
 * Rounds a set of holdings together so that their total is worth at least
 * (`up`) or at most (`down`) `need` €: whole lots first, then one more where
 * the rounding cut the most, never more than it takes. 'up' can stay below
 * `need` only when there is nothing left to take.
 */
export function roundLots(items: LotItem[], need: number, mode: 'up' | 'down'): Map<string, number> {
    const rows = items.filter(i => i.max > EPS && i.unitValue > 0).map(i => {
        const units = Math.min(i.units, i.max);
        const got = floorAllowed(i, units);
        return { i, got, cut: i.lot > 0 ? (units - got) / i.lot : 0, steps: [] as number[] };
    });
    let short = need - rows.reduce((s, r) => s + r.got * r.i.unitValue, 0);
    // A holding that trades in fractions fits the amount exactly.
    for (const r of rows) {
        if (r.i.lot > 0 || !(short > 0)) continue;
        const add = Math.min(r.i.max - r.got, short / r.i.unitValue);
        r.got += add;
        short -= add * r.i.unitValue;
    }
    const byCut = rows.filter(r => r.i.lot > 0).sort((a, b) => b.cut - a.cut);
    for (let moved = true; moved && short > CENT;) {
        moved = false;
        for (const r of byCut) {
            if (!(short > CENT)) break;
            if (r.got >= r.i.max - EPS) continue;
            const step = nextAllowed(r.i, r.got) - r.got;
            const value = step * r.i.unitValue;
            if (mode === 'down' && value > short + CENT) continue;
            r.got += step;
            r.steps.push(step);
            short -= value;
            moved = true;
        }
    }
    // A lot added early may no longer be needed once a bigger one is in.
    if (mode === 'up') {
        for (const r of [...byCut].sort((a, b) => b.i.unitValue * b.i.lot - a.i.unitValue * a.i.lot)) {
            const step = r.steps[r.steps.length - 1];
            if (step && short + step * r.i.unitValue <= CENT) {
                r.got -= step;
                short += step * r.i.unitValue;
            }
        }
    }
    return new Map(rows.filter(r => r.got > EPS).map(r => [r.i.key, r.got]));
}
