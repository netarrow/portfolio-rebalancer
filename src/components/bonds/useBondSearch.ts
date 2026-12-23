import { useEffect, useMemo, useState } from 'react';
import { fetchBondProposals } from '../../services/bondProposals';
import type { BondProposal } from '../../types';
import { bondSearchWindow, filterBonds, type BondSearch } from '../../utils/bondSearch';

/** A search on the bond monitors, shared by every form that picks a bond. */
export const useBondSearch = (initial: BondSearch) => {
    const [search, setSearch] = useState<BondSearch>(initial);
    const patch = (p: Partial<BondSearch>) => setSearch(prev => ({ ...prev, ...p }));

    // Results of the last search answered, keyed by its parameters: one still
    // running shows as loading until its key matches.
    const window = bondSearchWindow(search);
    const searchKey = window ? `${search.market}|${window.targetDate}|${window.maxMonthsBefore}` : '';
    const [found, setFound] = useState<{ key: string; list: BondProposal[] }>({ key: '', list: [] });
    useEffect(() => {
        if (!searchKey) return;
        let cancelled = false;
        const [market, targetDate, months] = searchKey.split('|');
        // Dates are typed a digit at a time: wait for them to settle.
        const timer = setTimeout(() => {
            void Promise.all((market === 'ALL' ? ['IT', 'EU'] as const : [market as 'IT' | 'EU'])
                .map(universe => fetchBondProposals({ targetDate, universe, minMonthsBefore: 0, maxMonthsBefore: Number(months) })))
                .then(lists => { if (!cancelled) setFound({ key: searchKey, list: lists.flat() }); });
        }, 300);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [searchKey]);

    const current = searchKey !== '' && found.key === searchKey;
    const results = useMemo(() => current ? filterBonds(found.list, search) : [], [current, found, search]);
    // The best fit whatever the order shown.
    const best = useMemo(() => current ? filterBonds(found.list, { ...search, sort: 'fit' })[0] : undefined, [current, found, search]);
    return { search, patch, all: found.list, results, best, valid: window !== null, loading: searchKey !== '' && !current };
};

export type BondSearchState = ReturnType<typeof useBondSearch>;
