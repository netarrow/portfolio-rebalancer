import type { BondProposal, VirtualBond } from '../types';
import { rankCapexBonds, type RankedBond } from './bondRanking';

/** Filters of the bond search, applied to what the monitors return. */
export interface BondSearch {
    market: 'IT' | 'EU' | 'ALL';
    /** Maturity window, YYYY-MM-DD, both included. */
    from: string;
    to: string;
    type: 'all' | 'fixed' | 'zero' | 'linked';
    /** Issuer country, the first two letters of the ISIN; '' = any. */
    country: string;
    /** Least yield, %. */
    minYield?: number;
    sort: 'fit' | 'yield' | 'maturity' | 'price';
}

/** `date` moved by whole months, kept inside the month it lands in. */
export const shiftMonths = (date: string, months: number): string => {
    const [y, m, d] = date.slice(0, 10).split('-').map(Number);
    const last = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
    return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
};

/** What a search starts from: Italian bonds maturing 1 to 6 months before the capex. */
export const defaultBondSearch = (capexDate: string): BondSearch => ({
    market: 'IT', from: shiftMonths(capexDate, -6), to: shiftMonths(capexDate, -1), type: 'all', country: '', sort: 'fit',
});

/**
 * The window as the server takes it, months before a date. A day of margin on
 * both sides (`filterBonds` applies the exact dates).
 */
export const bondSearchWindow = (s: Pick<BondSearch, 'from' | 'to'>): { targetDate: string; minMonthsBefore: number; maxMonthsBefore: number } | null => {
    if (!s.from || !s.to || s.from > s.to) return null;
    const [fy, fm] = s.from.split('-').map(Number);
    const [ty, tm] = s.to.split('-').map(Number);
    return { targetDate: s.to, minMonthsBefore: 0, maxMonthsBefore: (ty - fy) * 12 + tm - fm + 1 };
};

const kindOf = (b: BondProposal): 'fixed' | 'zero' | 'linked' => b.zeroCoupon ? 'zero' : b.calcType === 'Minimo' ? 'linked' : 'fixed';

/** One entry per ISIN, inside the filters, best first for the chosen order. */
export const filterBonds = (bonds: BondProposal[], s: BondSearch): RankedBond[] => {
    const unique = [...new Map(bonds.map(b => [b.isin, b])).values()];
    const list = rankCapexBonds(unique.filter(b => {
        const maturity = (b.maturityDate ?? '').slice(0, 10);
        return maturity >= s.from && maturity <= s.to
            && (s.type === 'all' || kindOf(b) === s.type)
            && (!s.country || b.isin.startsWith(s.country))
            && (s.minYield === undefined || (b.yield ?? -Infinity) >= s.minYield);
    }));
    // The ranking stays the tie-break: sort is stable.
    switch (s.sort) {
        case 'yield': return list.sort((a, b) => (b.bond.yield ?? -1e9) - (a.bond.yield ?? -1e9));
        case 'maturity': return list.sort((a, b) => a.bond.maturityDate.localeCompare(b.bond.maturityDate));
        case 'price': return list.sort((a, b) => (a.bond.price || 1e9) - (b.bond.price || 1e9));
        default: return list;
    }
};

/** The search a virtual bond was planned with. */
export const searchOfVirtualBond = (vb: Pick<VirtualBond, 'targetMaturityDate' | 'universe' | 'minMonthsBefore' | 'maxMonthsBefore'>): BondSearch => ({
    ...defaultBondSearch(vb.targetMaturityDate), market: vb.universe,
    from: shiftMonths(vb.targetMaturityDate, -vb.maxMonthsBefore), to: shiftMonths(vb.targetMaturityDate, -vb.minMonthsBefore),
});

/**
 * The search as a virtual bond keeps it, so that "Concretize" opens on it: with
 * a bond already picked, on its maturity (that bond included); else on the
 * capex date, with the months before it that cover the window.
 */
export const virtualBondWindow = (search: BondSearch, capexDate: string, picked?: BondProposal): Pick<VirtualBond, 'targetMaturityDate' | 'universe' | 'minMonthsBefore' | 'maxMonthsBefore'> => {
    if (picked) return { targetMaturityDate: picked.maturityDate.slice(0, 10), universe: picked.universe, minMonthsBefore: 0, maxMonthsBefore: 6 };
    const date = capexDate.slice(0, 10);
    // Dates left half typed: the usual window.
    const s = bondSearchWindow(search) ? search : { ...defaultBondSearch(date), market: search.market };
    let min = 0;
    while (min < 600 && shiftMonths(date, -(min + 1)) >= s.to) min++;
    let max = min;
    while (max < 600 && shiftMonths(date, -max) > s.from) max++;
    return { targetMaturityDate: date, universe: s.market === 'EU' ? 'EU' : 'IT', minMonthsBefore: min, maxMonthsBefore: max };
};
