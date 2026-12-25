import { useMemo } from 'react';
import { usePortfolio } from '../../context/PortfolioContext';
import { calculateAssets } from '../../utils/portfolioCalculations';
import {
    buildInvestmentPlan, investableByAccount, investmentPlanInput,
    type InvestmentPlan, type InvestmentPlanInput, type InvestmentPlanWarning,
} from '../../utils/investmentPlan';
import { useSecurityBuffer } from '../Portfolios/useSecurityBuffer';
import { useExpensePlanningTargets } from '../YnabImport/useExpensePlanningTargets';

export interface InvestmentPlanData {
    input: InvestmentPlanInput;
    warnings: InvestmentPlanWarning[];
    plan: InvestmentPlan;
}

/** The investment plan from the app's data, in the current counting scope. */
export const useInvestmentPlan = (now: Date): InvestmentPlanData => {
    const {
        portfolios, scopedTransactions, scopedBrokers, assetSettings, effectiveAssetSettings, marketData,
        ynabGoals, ynabGoalAllocations, virtualBonds, pacPlans, pacExecutions,
        wealthPlanSettings: { horizonYears },
    } = usePortfolio();
    const { report } = useSecurityBuffer();
    const { cashPlan, fundPortfolioIds } = useExpensePlanningTargets();

    return useMemo(() => {
        const valueWhere = (own: (t: (typeof scopedTransactions)[number]) => boolean, settings = effectiveAssetSettings) =>
            calculateAssets(scopedTransactions.filter(own), settings, marketData).summary.totalValue;
        const values = Object.fromEntries(portfolios.map(p => [p.id, valueWhere(t => t.portfolioId === p.id)]));
        const { input, warnings } = investmentPlanInput({
            report, cashPlan, fundPortfolioIds,
            // Cash allocated to a portfolio has its own to-do: it is never in the plan.
            accounts: investableByAccount({
                brokers: scopedBrokers.filter(b => !b.illiquid), cashPlan, reserveAllocatedCash: true,
                investedOf: id => valueWhere(t => t.brokerId === id, assetSettings),
            }),
            portfolios, valueOf: id => values[id] ?? 0,
            goals: ynabGoals, allocations: ynabGoalAllocations, virtualBonds,
            parkedOf: ticker => scopedTransactions.filter(t => t.ticker === ticker)
                .reduce((s, t) => s + (t.direction === 'Sell' ? -1 : 1) * t.amount * t.price, 0),
            pacPlans, pacExecutions,
            priceOf: t => marketData[t]?.price ?? marketData[t.toUpperCase()]?.price ?? 0,
            now, rules: { horizonYears },
        });
        return { input, warnings, plan: buildInvestmentPlan(input) };
    }, [portfolios, scopedTransactions, scopedBrokers, assetSettings, effectiveAssetSettings, marketData, ynabGoals, ynabGoalAllocations,
        virtualBonds, pacPlans, pacExecutions, report, cashPlan, fundPortfolioIds, horizonYears, now]);
};
