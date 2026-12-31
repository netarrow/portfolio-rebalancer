import { useMemo } from 'react';
import { usePortfolio } from '../../context/PortfolioContext';
import { pinnedAllocationCoverage } from '../../utils/goalAllocationCoverage';
import { capexNotesOutOfDate, wantsInvestedTag, type CapexCoverage } from '../../utils/ynabCapexNotes';
import { buildGoalRow } from './goalRows';

/** How each capex is held today, and which YNAB categories no longer say so. */
export const useCapexCoverage = () => {
    const { portfolios, transactions, effectiveAssetSettings, marketData, ynabGoalAllocations, ynabGoals, virtualBonds } = usePortfolio();
    const pinnedCoverage = useMemo(() => pinnedAllocationCoverage({
        portfolios, transactions, assetSettings: effectiveAssetSettings, marketData,
        allocations: ynabGoalAllocations, goals: ynabGoals, virtualBonds,
    }), [portfolios, transactions, effectiveAssetSettings, marketData, ynabGoalAllocations, ynabGoals, virtualBonds]);
    const coverage = useMemo((): CapexCoverage => {
        const rows = new Map(ynabGoals.map(g => [g.id, buildGoalRow(
            g, ynabGoalAllocations.filter(a => a.ynabGoalId === g.id), a => pinnedCoverage.get(a.id) ?? a.amount,
        )]));
        return {
            tagOf: id => { const r = rows.get(id); return !!r && wantsInvestedTag(r); },
            investedOf: id => rows.get(id)?.invested ?? 0,
        };
    }, [ynabGoals, ynabGoalAllocations, pinnedCoverage]);
    const outOfDate = useMemo(() => capexNotesOutOfDate(ynabGoals, coverage), [ynabGoals, coverage]);
    return { coverage, outOfDate, pinnedCoverage };
};
