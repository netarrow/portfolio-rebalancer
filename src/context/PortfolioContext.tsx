import React, { createContext, useContext, useMemo, useEffect, useState, useRef } from 'react';
import { calculateAssets, isGroupKey, isCashTicker, isVirtualBondTicker } from '../utils/portfolioCalculations';
import { useLocalStorage } from '../hooks/useLocalStorage';
import type { Transaction, Asset, AssetClass, PortfolioSummary, AssetSubClass, Portfolio, AllocationGroup, AssetDefinition, Broker, MacroAllocation, GoalAllocation, AssetAllocationSettings, PortfolioTargetConfig, LiquidityTargetConfig, Goal, YnabConfig, YnabCategory, YnabCategoryMapping, YnabMappingTarget, YnabFundingSettings, YnabCategoryGroupSummary, YnabGoal, SinkingCycle, YnabGoalAllocation, YnabGoalSyncCandidate, YnabMacroCategory, YnabMacroMappings, YnabDecisionHorizon, YnabLinkedCategory, YnabMonthSnapshot, YnabSpendingHistoryByBudget, PriceHistoryMap, PricePoint, VirtualBond, FreeCommissionPeriod, PlannedForecastExpense, AssetScope, HomeChartMode, Person, YnabAccountMapping, YnabAccountMappings, BrokerCashHistory, YnabBudgetRef, BrokerLiquiditySyncRow, BrokerAccrual, PacPlan, PacExecution, PriceSource, GoalFlowPortfolioState, YnabTrackingConfig, YnabWriteLogEntry, YnabCategoryTarget, YnabCategoryTargetState, YnabGoalQuote, OperationRecord, SecurityBufferSettings, WealthPlanSettings } from '../types';
import { getVirtualBondTicker, getVirtualBondId, DEFAULT_YNAB_FUNDING_SETTINGS, DEFAULT_SECURITY_BUFFER_SETTINGS, DEFAULT_WEALTH_PLAN_SETTINGS, EMPTY_YNAB_TRACKING_CONFIG } from '../types';
import { normalizeYnabTrackingConfig, withEntry } from '../utils/ynabTrackingPlan';
import { checkYnabGuardBudget, checkYnabWriteTarget } from '../utils/ynabWriteGuard';
import { executeMigration, executeReassignment, executeRevaluation, buildOrphanRelease, goalHeldUnits, goalsHoldingShares, rollbackWriteEntry, rollbackDependents, normalizeYnabWriteLog, normalizeYnabGoalQuotes, migratedBrokerIds, upsertWriteLogEntry, type MigrationPreview, type ReassignmentPreview, type RevaluationPreview, type YnabWriteApi } from '../utils/ynabWriteBack';
import type { PortfolioTargetUnit } from '../types';
import { resolveAmountTargets, derivePercentAllocations, sameAllocations } from '../utils/amountTargets';
import { highWindowStart } from '../utils/purchaseTiming';
import { appendDailySnapshot, upsertTickerHistory, mergeHistoryMaps, mergeLatestCloses, priceAtDetailed } from '../utils/priceHistory';
import { alignForecastWithGoals, followGoalsInForecast, isToolGoal, linkGoalToCategory, makeToolGoal } from '../utils/toolGoals';
import { payGoal, reopenGoal, undoPayment } from '../utils/paidGoals';
import { normalizeWealthPlanSettings } from '../utils/wealthPyramid';
import { addPeriods, carryInFor, computeInstalment, generateInstalments } from '../utils/pacSchedule';
import type { PortfolioInstalment } from '../utils/pacPortfolio';
import { fetchAssetHistory } from '../services/marketData';
import { listBudgets as ynabListBudgets, getCurrentMonthCategories as ynabGetCategories, getAverageBudgetedByCategory as ynabGetAverages, listCategoryGroups as ynabListGroups, getGoalCategories as ynabGetGoalCategories, getMonthlyBudgetSnapshots as ynabGetMonthlySnapshots, listAccounts as ynabListAccounts, listAccountsByBudget as ynabListAccountsByBudget, listAccountMovements as ynabListAccountMovements, rollingMonthsIso, milliunitsToEur, createTransactions as ynabCreateTransactions, deleteTransaction as ynabDeleteTransaction, createTrackingAccount as ynabCreateTrackingAccount, updateTransaction as ynabUpdateTransaction, updateCategory as ynabUpdateCategory } from '../services/ynabApi';
import type { YnabBudgetSummary, YnabAccountSummary } from '../services/ynabApi';
import { brokerCashSources as buildBrokerCashSources, type BrokerCashSources } from '../utils/brokerCashHistory';
import { assignYnabAccountMapping, groupMappingsByBudget, mappingKey, normalizeYnabAccountMappings } from '../utils/ynabAccountMappings';
import { computeBrokerAccrual, isRemunerationActive, todayIso as currentIsoDate } from '../utils/brokerRemuneration';
import { getExcludedBrokerIds, hasScopeFlags } from '../utils/assetScope';
import { parseGoalDescriptor, nativeGoalTarget } from '../utils/ynabGoalParser';
import type { CapexNoteRow, FreshCapexCategory } from '../utils/ynabCapexNotes';
import { addOperationRecord, normalizeOperations } from '../utils/operationsQueue';
import { parsePrbLine, stripInvestedTag } from '../utils/ynabGoalParser';
import { categoryTargetPatch, restoreTargetPatch, targetTaken } from '../utils/ynabCategoryTarget';
import { buildPlannedForecastExpenses, isForecastableYnabGoal } from '../utils/plannedForecastExpenses';
import { mergeYnabGoalsFromCandidates, resolveGoalTarget } from '../utils/ynabGoalSync';
import { buildFundingCommit, isRegisterableOrder, roundCents } from '../utils/ynabFundingPlan';
import type { FundingOrder, FundingTransfer } from '../utils/ynabFundingPlan';
import type { YnabGoalSyncReport } from '../utils/ynabGoalSync';
import io from 'socket.io-client';
import { UpdateJobClient } from '../services/updateJobClient';
import PriceUpdateModal, { type PriceUpdateItem } from '../components/modals/PriceUpdateModal';
import { allocationPortfolioIds, groupHoldings, splitGroupAllocations, wholeTakenBy, withWholeAmounts } from '../utils/groupGoalAllocations';
import { migrateRatioGroups, normalizeAssetAllocationSettings } from '../utils/assetAllocation';
import { buildPortfolioTree } from '../utils/portfolioGroups';
import { LIQUIDITY_LEVEL_ID } from '../utils/goalFlows';
import type { RelocationRequest } from '../utils/fundRelocation';
import { MERGED_PORTFOLIO_PREFIX, isMergedPortfolioId } from '../utils/mergedGroup';

/**
 * Set once Asset Allocation has been rewritten: the parent/child ratio moved
 * onto the portfolios, ratio groups removed, and each group's member rows
 * folded into one row for the group.
 */
const GROUP_RATIO_MIGRATION_KEY = 'portfolio_group_ratio_migrated_v2';
import Swal from 'sweetalert2';
import { encrypt, decrypt, uploadToAzure, downloadFromAzure, readAzureCopy } from '../services/azureSync';
import { azureCopyState, backupFingerprint } from '../utils/azureGuard';
import type { AzureConfig, SyncPayload } from '../services/azureSync';
import { backupStorageEntries, buildBackupData, isEmptyBackup, parseBackupData, type BackupData, type ParsedBackup, type StoredBackupField } from '../utils/backupPayload';
import { SecurityContext } from './SecurityContext';

// Legacy Type for Migration
type Target = AssetDefinition & { targetPercentage?: number };

/** One result of a price or history update, as the server sends it. */
interface UpdateItemEvent {
    isin: string;
    success: boolean;
    error?: string;
    cached?: boolean;
    data?: Pick<PriceUpdateItem, 'currency' | 'sourceCurrency' | 'fxRate' | 'fxBasis' | 'spreadPercent' | 'volatility' | 'indexationCoefficient'> & {
        currentPrice?: number;
        lastUpdated?: string;
        points?: Array<{ date: string; price: number }>;
        granularity?: 'D' | 'M';
        priceBasis?: 'clean' | 'dirty';
    };
}

interface PortfolioContextType {
    transactions: Transaction[];
    assetSettings: AssetDefinition[];
    effectiveAssetSettings: AssetDefinition[];
    assets: Asset[];
    portfolios: Portfolio[];
    brokers: Broker[];
    goals: Goal[];
    assetAllocationSettings: AssetAllocationSettings;
    summary: PortfolioSummary;
    macroAllocations: MacroAllocation;
    goalAllocations: GoalAllocation;
    addTransaction: (transaction: Transaction) => void;
    updateTransaction: (transaction: Transaction) => void;
    deleteTransaction: (id: string) => void;
    updateAssetSettings: (ticker: string, source?: PriceSource, label?: string, assetClass?: AssetClass, assetSubClass?: AssetSubClass) => void;
    updatePortfolioAllocation: (portfolioId: string, ticker: string, percentage: number) => void;
    setPortfolioTargetMode: (portfolioId: string, mode: PortfolioTargetUnit) => void;
    updatePortfolioAmountTarget: (portfolioId: string, key: string, amount: number) => void;
    upsertAllocationGroup: (portfolioId: string, group: AllocationGroup) => void;
    deleteAllocationGroup: (portfolioId: string, groupId: string) => void;
    updateMacroAllocation: (allocations: MacroAllocation) => void;
    updateGoalAllocation: (allocations: GoalAllocation) => void;
    updateTransactionsBulk: (ids: string[], updates: Partial<Transaction>) => void;
    refreshPrices: () => Promise<void>;
    // Day-by-day price history (local-only, NOT synced to Azure; separate backup JSON)
    priceHistory: PriceHistoryMap;
    refreshHistory: () => Promise<void>;
    // Past cash movements of the brokers linked to a YNAB account (local-only cache)
    brokerCashHistory: BrokerCashHistory;
    refreshBrokerCashHistory: () => Promise<void>;
    // The same, as the value charts count it
    brokerCashSources: BrokerCashSources;
    importPriceHistory: (history: PriceHistoryMap, mode: 'merge' | 'replace') => boolean;
    // Private-tier "Update Price" unlock key (local-only, never synced to Azure).
    privateTierKey: string;
    setPrivateTierKey: (key: string) => void;
    resetPortfolio: () => void;
    loadMockData: () => void;
    marketData: Record<string, { price: number, lastUpdated: string, spreadPercent?: number | null, volatility?: number | null, indexationCoefficient?: number | null }>;
    addPortfolio: (portfolio: Portfolio) => void;
    updatePortfolio: (portfolio: Portfolio) => void;
    deletePortfolio: (id: string) => void;
    addBroker: (broker: Broker) => void;
    updateBroker: (broker: Broker) => void;
    /** Linked brokers' minimum from Expense Planning (brokerId → €, null = back to the typed one). */
    syncLinkedBrokerMinimums: (values: Record<string, number | null>) => void;
    deleteBroker: (id: string) => void;
    addGoal: (goal: Goal) => void;
    updateGoal: (goal: Goal) => void;
    deleteGoal: (id: string) => void;
    updatePortfolioTarget: (portfolioId: string, target: PortfolioTargetConfig | null) => void;
    updateLiquidityTarget: (target: LiquidityTargetConfig | undefined) => void;
    resetAssetAllocationSettings: () => void;
    // Deprecated accessors for compatibility during transition
    targets: AssetDefinition[];
    importData: (data: any) => Promise<boolean>;
    // Everything the JSON backup and the Azure blob carry (one definition).
    getBackupData: () => BackupData;
    updateMarketData: (ticker: string, price: number, lastUpdated: string, extra?: { spreadPercent?: number | null; volatility?: number | null; indexationCoefficient?: number | null }) => void;
    addTransactionsBulk: (newTransactions: Transaction[], opts?: { skipCashSync?: boolean }) => void;
    /** brokerId → € added to currentLiquidity. Delta-based, so it composes. */
    adjustBrokerLiquidity: (deltas: Record<string, number>) => void;
    // Aggregate section UI preferences (synced)
    aggregateExcludedTickers: string[];
    setAggregateExcludedTickers: (tickers: string[] | ((prev: string[]) => string[])) => void;
    // Goal rebalance widget targets (persisted and synced with Azure)
    goalModeTargets: Record<string, number>;
    goalFlowPortfolioStates: Record<string, GoalFlowPortfolioState>;
    setGoalModeTargets: (targets: Record<string, number> | ((prev: Record<string, number>) => Record<string, number>)) => void;
    setGoalFlowPortfolioStates: (states: Record<string, GoalFlowPortfolioState> | ((prev: Record<string, GoalFlowPortfolioState>) => Record<string, GoalFlowPortfolioState>)) => void;
    // Azure sync
    azureConfig: AzureConfig;
    setAzureConfig: (config: AzureConfig | ((prev: AzureConfig) => AzureConfig)) => void;
    syncToAzure: () => Promise<{ ok: boolean; error?: string }>;
    restoreFromAzure: () => Promise<{ ok: boolean; error?: string }>;
    azureSyncing: boolean;
    // YNAB integration
    ynabConfig: YnabConfig | null;
    setYnabConfig: (config: YnabConfig | null) => void;
    ynabCategories: YnabCategory[];
    ynabMappings: YnabCategoryMapping[];
    ynabListBudgets: (apiKey: string) => Promise<{ ok: boolean; budgets?: YnabBudgetSummary[]; error?: string }>;
    syncYnabBudget: () => Promise<{ ok: boolean; error?: string }>;
    setYnabMapping: (categoryId: string, target: YnabMappingTarget) => void;
    /** The account a category's money leaves from — and sits on; null clears it. */
    setYnabMappingSource: (categoryId: string, brokerId: string | null) => void;
    /** Whether a category counts toward the emergency fund. */
    setYnabMappingEmergency: (categoryId: string, emergencyFund: boolean) => void;
    /**
     * The YNAB goal tracking a category, created from the category when it has
     * none yet (outside the goals group). Its allocations are where the
     * category's money is invested.
     */
    ensureCategoryGoal: (categoryId: string) => YnabGoal | null;
    /** Sets a category's goal target by hand (creating the goal if needed). */
    setCategoryGoalTarget: (categoryId: string, target: { amount?: number | null; date?: string | null }) => void;
    /** Makes a planned capex cyclical (or one-off again, with null). */
    /** goalId → € added to its YNAB cash as known here, until the next sync reads the real one. */
    adjustYnabGoalCash: (deltas: Record<string, number>) => void;
    setYnabGoalCycle: (goalId: string, cycle: SinkingCycle | null) => void;
    // Funding plan: how the mapped categories are turned into wires and orders,
    // and the one-click registration of the orders it proposes.
    ynabFundingSettings: YnabFundingSettings;
    setYnabFundingSettings: (settings: YnabFundingSettings | ((prev: YnabFundingSettings) => YnabFundingSettings)) => void;
    registerYnabFundingOrders: (
        orders: FundingOrder[],
        opts?: { date?: string; creditTransfers?: FundingTransfer[] },
    ) => { ok: boolean; registered: number; skipped: number; error?: string };
    disconnectYnab: () => void;
    ynabSyncing: boolean;
    // Broker ↔ YNAB account mapping (1:1 per budget) and liquidity refresh from
    // account balances. Mappings may span several budgets of the same token.
    ynabAccountMappings: YnabAccountMappings;
    setYnabAccountMapping: (brokerId: string, mapping: YnabAccountMapping | null) => void;
    refreshYnabBudgets: () => Promise<{ ok: boolean; budgets?: YnabBudgetRef[]; error?: string }>;
    listYnabAccounts: (budgetId?: string) => Promise<{ ok: boolean; accounts?: YnabAccountSummary[]; error?: string }>;
    prepareBrokerLiquiditySync: () => Promise<{ ok: boolean; rows?: BrokerLiquiditySyncRow[]; error?: string; reason?: 'empty' }>;
    applyBrokerLiquiditySync: (rows: BrokerLiquiditySyncRow[]) => { ok: boolean; updated: number; interest: number; fromYnab: number; credits: number };
    brokerLiquiditySyncing: boolean;
    // Off-budget map: how the broker tracking accounts are split by purpose.
    // A preview configuration only — nothing here writes to YNAB.
    ynabTrackingConfig: YnabTrackingConfig;
    setYnabTrackingBrokerSource: (brokerId: string, accountId: string | null) => void;
    setYnabTrackingDestinationAccount: (destinationKey: string, accountId: string | null) => void;
    setYnabTrackingBrokerInclusion: (brokerId: string, included: boolean | null) => void;
    // Write guard (Settings): the only budget and off-budget accounts the
    // off-budget map may link and any write-back may touch.
    setYnabWriteGuardBudget: (budgetId: string | null) => void;
    setYnabWriteGuardAccounts: (accountIds: string[]) => void;
    // Write-back: every write to YNAB, recorded before and after it happens,
    // and the goal shares frozen in units by a migration.
    ynabWriteLog: YnabWriteLogEntry[];
    ynabGoalQuotes: YnabGoalQuote[];
    ynabMigratedBrokerIds: string[];
    executeYnabMigration: (preview: MigrationPreview) => Promise<{ ok: boolean; entry?: YnabWriteLogEntry; error?: string }>;
    executeYnabReassignment: (preview: ReassignmentPreview) => Promise<{ ok: boolean; entry?: YnabWriteLogEntry; error?: string }>;
    executeYnabRevaluation: (preview: RevaluationPreview, selected: Set<string>) => Promise<{ ok: boolean; entry?: YnabWriteLogEntry; error?: string }>;
    releaseYnabOrphanShares: (orphans: { goalId: string; goalName: string; holdingKey: string; portfolioId: string; brokerId: string; ticker: string; quantity: number; cost: number }[]) => { ok: boolean; error?: string };
    rollbackYnabWrite: (entryId: string) => Promise<{ ok: boolean; error?: string; accountsLeft?: { id: string; name: string }[] }>;
    /** Execute → Operations: what was run from there, and the snoozed to-dos. */
    operations: OperationRecord[];
    recordOperation: (record: Omit<OperationRecord, 'id' | 'at'> & { at?: string }) => void;
    /**
     * Capital Allocation's queue of moves, kept across pages (local only, a
     * draft: not in the backup) so Operations can fill it and list it.
     */
    relocationQueue: RelocationRequest[];
    setRelocationQueue: (next: RelocationRequest[] | ((prev: RelocationRequest[]) => RelocationRequest[])) => void;
    /**
     * Buy orders paid with a portfolio's own cash: lowers its Liquidity and the
     * cash earmarked to it at each broker by what was spent there.
     */
    consumePortfolioCash: (portfolioId: string, spentByBroker: Record<string, number>) => void;
    /** The capex categories' notes, names and targets, read now from YNAB (by id). */
    readCapexNotes: () => Promise<{ ok: boolean; notes?: Map<string, FreshCapexCategory>; error?: string }>;
    /** Writes the capex [PRB] note lines, [Invested] postfixes and YNAB targets, one log entry for all of them. */
    writeCapexNotes: (rows: CapexNoteRow[]) => Promise<{ ok: boolean; written: number; error?: string }>;
    ynabWriting: boolean;
    // YNAB Goals (entità separata dai Goal manuali)
    ynabGoals: YnabGoal[];
    /** Portfolio by portfolio: an allocation on a parent/child group comes as one part per member. */
    ynabGoalAllocations: YnabGoalAllocation[];
    listYnabCategoryGroups: () => Promise<{ ok: boolean; groups?: YnabCategoryGroupSummary[]; error?: string }>;
    setYnabGoalsGroup: (groupId: string, groupName: string) => void;
    prepareYnabGoalsSync: () => Promise<{ ok: boolean; candidates?: YnabGoalSyncCandidate[]; error?: string }>;
    applyYnabGoalsSync: (candidates: YnabGoalSyncCandidate[]) => { ok: boolean; report?: YnabGoalSyncReport; goals?: YnabGoal[]; error?: string };
    deleteYnabGoal: (ynabGoalId: string) => { ok: boolean; error?: string };
    /** `group`: on the whole parent/child group of `portfolioId`. */
    addAllocation: (input: { portfolioId: string; ynabGoalId: string; amount: number; ticker?: string; group?: boolean; whole?: boolean; allowOverallocation?: boolean }) => { ok: boolean; error?: string };
    updateAllocation: (allocationId: string, input: { amount: number; ticker?: string; whole?: boolean; allowOverallocation?: boolean }) => { ok: boolean; error?: string };
    removeAllocation: (allocationId: string) => void;
    /** With `group`, over every member of its parent/child group. */
    getPortfolioAllocationSummary: (portfolioId: string, group?: boolean) => { allocated: number; available: number; drift: number; currentValue: number };
    /** As stored, to show and edit: an allocation on a group is one record. */
    getYnabGoalAllocations: (ynabGoalId: string) => YnabGoalAllocation[];
    ynabGoalsSyncing: boolean;
    // Forecast planned expenses imported from YNAB goals (auto-seeded on first
    // use; null = never initialized, [] = user cleared them all)
    plannedForecastExpenses: PlannedForecastExpense[] | null;
    setPlannedForecastExpenses: (expenses: PlannedForecastExpense[] | ((prev: PlannedForecastExpense[] | null) => PlannedForecastExpense[])) => void;
    restorePlannedForecastExpenses: () => PlannedForecastExpense[];
    // YNAB spending analysis (rolling 12 months of budget/activity/income).
    // The analysis runs on one budget at a time — `ynabSummaryBudgetId` — while
    // every budget's history is kept side by side, so switching is free.
    ynabSummaryBudgetId: string | null;
    setYnabSummaryBudget: (budgetId: string) => void;
    ynabSpendingHistory: YnabMonthSnapshot[]; // of the selected budget
    ynabSpendingHistoryByBudget: YnabSpendingHistoryByBudget; // every synced budget
    ynabSpendingLastSyncAt: string | null;    // of the selected budget
    ynabMacroMappings: YnabMacroMappings;
    // Which source (family or a person) each budget's income/expenses belong to.
    ynabBudgetOwners: Record<string, string>;
    setYnabBudgetOwner: (budgetId: string, owner: string) => void;
    syncYnabSpending: (budgetId?: string) => Promise<{ ok: boolean; error?: string }>;
    setYnabGroupMacro: (groupId: string, macro: YnabMacroCategory | null) => void;
    setYnabCategoryMacro: (categoryId: string, macro: YnabMacroCategory | null) => void;
    /** Split a category's outflow by another budget's spending mix (null = unlink). */
    setYnabCategoryLinkedBudget: (categoryId: string, budgetId: string | null) => void;
    setYnabCategoryLinkedCategory: (categoryId: string, target: YnabLinkedCategory | null) => void;
    /** Decision horizon of a group (null = clear) or of a category (null = inherit from group). */
    setYnabGroupDecision: (groupId: string, decision: YnabDecisionHorizon | null) => void;
    setYnabCategoryDecision: (categoryId: string, decision: YnabDecisionHorizon | null) => void;
    ynabSpendingSyncing: boolean;
    // Free-buy promo lists (ISINs commission-free to buy in a given month)
    freeCommissionPeriods: FreeCommissionPeriod[];
    setFreeCommissionPeriods: (periods: FreeCommissionPeriod[] | ((prev: FreeCommissionPeriod[]) => FreeCommissionPeriod[])) => void;
    // Household members: personal brokers can be attributed to one, so the
    // counting views can be filtered per person (e.g. "A + family", "only A").
    people: Person[];
    addPerson: (name: string) => void;
    renamePerson: (id: string, name: string) => void;
    deletePerson: (id: string) => void;
    // Asset scope: app-wide include/exclude of family, illiquid and per-person
    // brokers in the counting views. Scoped* mirrors
    // transactions/brokers/assets/summary with excluded brokers' transactions
    // and liquidity removed.
    assetScope: AssetScope;
    homeChartMode: HomeChartMode;
    setHomeChartMode: (mode: HomeChartMode) => void;
    setAssetScope: (scope: AssetScope | ((prev: AssetScope) => AssetScope)) => void;
    hasScopeFlaggedBrokers: boolean;
    scopedTransactions: Transaction[];
    scopedBrokers: Broker[];
    scopedAssets: Asset[];
    scopedSummary: PortfolioSummary;
    // Virtual bonds
    virtualBonds: VirtualBond[];
    addVirtualBond: (bond: VirtualBond) => void;
    updateVirtualBond: (bond: VirtualBond) => void;
    deleteVirtualBond: (id: string) => void;
    parkVirtualBond: (id: string, amount: number, brokerId?: string, portfolioId?: string) => void;
    concretizeVirtualBond: (id: string, fill: { isin: string; quantity: number; price: number; brokerId?: string; portfolioId?: string; source?: PriceSource; label?: string; maturityDate?: string }) => void;
    /** Store bonds' maturity dates (ticker → 'YYYY-MM-DD'), creating the asset row when missing. */
    setAssetMaturities: (dates: Record<string, string>) => void;
    // PAC (piano di accumulo) auto-tracking
    pacPlans: PacPlan[];
    pacExecutions: PacExecution[];
    // Security Buffer target (Portfolios page)
    securityBufferSettings: SecurityBufferSettings;
    setSecurityBufferSettings: (next: SecurityBufferSettings) => void;
    // Goal Pyramid (Plan → Goal Pyramid)
    wealthPlanSettings: WealthPlanSettings;
    updateWealthPlan: (update: (prev: WealthPlanSettings) => WealthPlanSettings) => void;
    /** A goal with no YNAB category: created when `id` is absent. Returns its id. */
    saveToolGoal: (goal: { id?: string; name: string; amount: number; targetDate?: string }) => string;
    /** The expense was made on that day. A one-off closes; a cyclical one is emptied and starts its next cycle. */
    markGoalPaid: (goalId: string, paidAt: string) => void;
    /** Undo of the last payment: its investments are allocated to it again. */
    reopenPaidGoal: (goalId: string) => void;
    /** Merge a goal created here into a YNAB category (its capex, when it has one). */
    linkToolGoal: (goalId: string, categoryId: string) => boolean;
    addPacPlan: (plan: PacPlan) => void;
    updatePacPlan: (plan: PacPlan) => void;
    deletePacPlan: (id: string) => void;
    confirmPacInstalment: (planId: string, dueDate: string, opts?: { manualPrice?: number }) => { ok: boolean; error?: string };
    /** Portfolio plan: records the (reviewed) orders of one installment. */
    confirmPacPortfolioInstalment: (planId: string, dueDate: string, result: PortfolioInstalment) => { ok: boolean; error?: string };
    skipPacInstalment: (planId: string, dueDate: string) => void;
    unskipPacInstalment: (planId: string, dueDate: string) => void;
    undoPacInstalment: (planId: string, dueDate: string) => { ok: boolean };
    backfillTickerHistory: (ticker: string, source: PriceSource, beginDate?: string) => Promise<{ ok: boolean; error?: string }>;
}

const PortfolioContext = createContext<PortfolioContextType | undefined>(undefined);

export const usePortfolio = () => {
    const context = useContext(PortfolioContext);
    if (!context) {
        throw new Error('usePortfolio must be used within a PortfolioProvider');
    }
    return context;
};

// Default targets


export const PortfolioProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    // Local encryption (SLE), so the restore persists exactly as useLocalStorage does.
    const security = useContext(SecurityContext);
    const [transactions, setTransactions] = useLocalStorage<Transaction[]>('portfolio_transactions', []);
    const [assetSettings, setAssetSettings] = useLocalStorage<AssetDefinition[]>('portfolio_assets_v1', []);
    // Legacy state for migration only
    const [oldTargets, setOldTargets] = useLocalStorage<Target[]>('portfolio_targets_v2', []);
    const [portfolios, setPortfolios] = useLocalStorage<Portfolio[]>('portfolio_list', []);
    const [brokers, setBrokers] = useLocalStorage<Broker[]>('portfolio_brokers', []);
    const [goals, setGoals] = useLocalStorage<Goal[]>('portfolio_goals', []);
    const [marketData, setMarketData] = useLocalStorage<Record<string, { price: number, lastUpdated: string, spreadPercent?: number | null, volatility?: number | null, indexationCoefficient?: number | null }>>('portfolio_market_data', {});
    // Day-by-day close-price history per ticker. Local-only by design: NOT part
    // of the Azure SyncPayload (it would re-upload megabytes on every debounced
    // sync) and NOT part of the v4 backup — it has its own export/import JSON.
    const [priceHistory, setPriceHistory] = useLocalStorage<PriceHistoryMap>('portfolio_price_history', {});
    const [storedAssetAllocationSettings, setStoredAssetAllocationSettings] = useLocalStorage<AssetAllocationSettings>(
        'portfolio_asset_allocation_v1',
        { portfolioTargets: {} }
    );

    // New State for Macro/Goal Targets
    const [macroAllocations, setMacroAllocations] = useLocalStorage<MacroAllocation>('portfolio_macro_targets', {});
    const [goalAllocations, setGoalAllocations] = useLocalStorage<GoalAllocation>('portfolio_goal_targets', {});

    // Aggregate section UI preferences (persisted and synced with Azure)
    const [aggregateExcludedTickers, setAggregateExcludedTickers] = useLocalStorage<string[]>('aggregate-excluded-tickers', []);
    const [goalModeTargets, setGoalModeTargets] = useLocalStorage<Record<string, number>>('goal_mode_targets', {});
    // Which portfolios the Fund Relocation pyramid may move, freeze or ignore.
    // A planner setting, not a counting one: no other view reads it.
    const [goalFlowPortfolioStates, setGoalFlowPortfolioStates] =
        useLocalStorage<Record<string, GoalFlowPortfolioState>>('goal_flow_portfolio_states', {});

    // Azure sync config — excluded from backup, restore and sync payload by design
    const [azureConfig, setAzureConfig] = useLocalStorage<AzureConfig>('portfolio_azure_config', {
        sasUrl: '', passphrase: '', enabled: false, lastSync: null
    });
    const [azureSyncing, setAzureSyncing] = useState(false);

    // Private-tier "Update Price" key — entered by the user, stored locally only
    // (benefits from SLE encryption when enabled) and intentionally excluded
    // from the Azure sync payload. The matching valid keys live in the server's
    // Azure env config; the client just forwards whatever the user typed.
    // The storage key keeps its original name so an already configured key
    // survives the public/private tier renaming.
    const [privateTierKey, setPrivateTierKey] = useLocalStorage<string>('portfolio_premium_price_key', '');

    // YNAB integration — apiKey + snapshot categorie SOLO LOCALI (non sincronizzati su Azure).
    // I mapping sono invece inclusi nel SyncPayload per propagarsi fra device.
    const [ynabConfig, setYnabConfigState] = useLocalStorage<YnabConfig | null>('portfolio_ynab_config', null);
    const [ynabCategories, setYnabCategories] = useLocalStorage<YnabCategory[]>('portfolio_ynab_categories', []);
    const [ynabMappings, setYnabMappings] = useLocalStorage<YnabCategoryMapping[]>('portfolio_ynab_mappings', []);
    const [ynabFundingSettings, setYnabFundingSettings] = useLocalStorage<YnabFundingSettings>('portfolio_ynab_funding', DEFAULT_YNAB_FUNDING_SETTINGS);
    const [ynabAccountMappings, setYnabAccountMappings] = useLocalStorage<YnabAccountMappings>('portfolio_ynab_account_mappings', {});
    const [storedYnabTrackingConfig, setYnabTrackingConfig] = useLocalStorage<YnabTrackingConfig>('portfolio_ynab_tracking_config', EMPTY_YNAB_TRACKING_CONFIG);
    const ynabTrackingConfig = useMemo(() => normalizeYnabTrackingConfig(storedYnabTrackingConfig), [storedYnabTrackingConfig]);
    const [storedYnabWriteLog, setYnabWriteLog] = useLocalStorage<YnabWriteLogEntry[]>('portfolio_ynab_write_log', []);
    const ynabWriteLog = useMemo(() => normalizeYnabWriteLog(storedYnabWriteLog), [storedYnabWriteLog]);
    const [storedYnabGoalQuotes, setYnabGoalQuotes] = useLocalStorage<YnabGoalQuote[]>('portfolio_ynab_goal_quotes', []);
    const [storedOperations, setOperations] = useLocalStorage<OperationRecord[]>('portfolio_operations', []);
    const operations = useMemo(() => normalizeOperations(storedOperations), [storedOperations]);
    const [storedRelocationQueue, setRelocationQueue] = useLocalStorage<RelocationRequest[]>('portfolio_relocation_queue', []);
    // A move whose portfolio has since been deleted cannot be planned: it is dropped.
    const relocationQueue = useMemo(() => {
        if (!Array.isArray(storedRelocationQueue)) return [];
        const ids = new Set(portfolios.map(p => p.id));
        const valid = (e: RelocationRequest['from']) => !!e && (e.kind !== 'portfolio' || ids.has(e.portfolioId));
        return storedRelocationQueue.filter(r => r && valid(r.from) && valid(r.to) && r.netAmount > 0);
    }, [storedRelocationQueue, portfolios]);
    const ynabGoalQuotes = useMemo(() => normalizeYnabGoalQuotes(storedYnabGoalQuotes), [storedYnabGoalQuotes]);
    const [ynabWriting, setYnabWriting] = useState(false);
    const [ynabSyncing, setYnabSyncing] = useState(false);
    const [brokerLiquiditySyncing, setBrokerLiquiditySyncing] = useState(false);
    const [ynabGoals, setYnabGoals] = useLocalStorage<YnabGoal[]>('portfolio_ynab_goals', []);
    const [ynabGoalAllocations, setYnabGoalAllocations] = useLocalStorage<YnabGoalAllocation[]>('portfolio_ynab_goal_allocations', []);
    const [ynabGoalsSyncing, setYnabGoalsSyncing] = useState(false);
    // Forecast expenses derived from YNAB goals. null = never seeded (auto-import
    // on first eligible goals), [] = user deliberately emptied the plan.
    const [storedPlannedForecastExpenses, setStoredPlannedForecastExpenses] = useLocalStorage<PlannedForecastExpense[] | null>('portfolio_forecast_planned_expenses', null);
    // Broker cash movements, local-only: read again from YNAB in one request per broker.
    const [brokerCashHistory, setBrokerCashHistory] = useLocalStorage<BrokerCashHistory>('portfolio_broker_cash_history', {});
    // Rolling-year spending history is local-only (like priceHistory): it can
    // grow large and is rebuilt from YNAB with a single sync. Keyed by budget id;
    // the legacy shape was a bare array for the primary budget (migration below),
    // so the stored value is read as either and normalised right after.
    const [storedYnabSpendingHistory, setStoredYnabSpendingHistory] =
        useLocalStorage<YnabSpendingHistoryByBudget | YnabMonthSnapshot[]>('portfolio_ynab_spending_history', {});
    const [ynabMacroMappings, setYnabMacroMappings] = useLocalStorage<YnabMacroMappings>('portfolio_ynab_macro_mappings', { groups: {}, categories: {} });
    // budgetId -> income/expense source: FAMILY_SOURCE or a Person id. A YNAB
    // budget is the finest grain at which income is attributable (month totals
    // carry no payee/account breakdown), so the Forecast source filter counts
    // whole budgets. Unlisted budgets count as family.
    const [ynabBudgetOwners, setYnabBudgetOwners] = useLocalStorage<Record<string, string>>('portfolio_ynab_budget_owners', {});
    const [ynabSpendingSyncing, setYnabSpendingSyncing] = useState(false);
    const [virtualBonds, setVirtualBonds] = useLocalStorage<VirtualBond[]>('portfolio_virtual_bonds', []);
    const [freeCommissionPeriods, setFreeCommissionPeriods] = useLocalStorage<FreeCommissionPeriod[]>('portfolio_free_commissions', []);
    // Include everything by default — the toggles narrow the scope.
    const [assetScope, setAssetScope] = useLocalStorage<AssetScope>('portfolio_asset_scope', { includeFamily: true, includeIlliquid: true });
    const [homeChartMode, setHomeChartMode] = useLocalStorage<HomeChartMode>('portfolio_home_chart_mode', 'value');
    // Household members a personal broker can be attributed to.
    const [people, setPeople] = useLocalStorage<Person[]>('portfolio_people', []);

    const [pacPlans, setPacPlans] = useLocalStorage<PacPlan[]>('portfolio_pac_plans', []);
    const [pacExecutions, setPacExecutions] = useLocalStorage<PacExecution[]>('portfolio_pac_executions', []);
    const [storedSecurityBufferSettings, setSecurityBufferSettings] = useLocalStorage<SecurityBufferSettings>('portfolio_security_buffer', DEFAULT_SECURITY_BUFFER_SETTINGS);
    // Defaults under the stored fields, so a partial object still has a floor and a credit.
    const securityBufferSettings = useMemo<SecurityBufferSettings>(
        () => ({ ...DEFAULT_SECURITY_BUFFER_SETTINGS, ...storedSecurityBufferSettings, roles: storedSecurityBufferSettings?.roles ?? {} }),
        [storedSecurityBufferSettings]);
    const [storedWealthPlan, setStoredWealthPlan] = useLocalStorage<WealthPlanSettings>('portfolio_wealth_plan', DEFAULT_WEALTH_PLAN_SETTINGS);
    const wealthPlanSettings = useMemo(() => normalizeWealthPlanSettings(storedWealthPlan), [storedWealthPlan]);
    const updateWealthPlan = (update: (prev: WealthPlanSettings) => WealthPlanSettings) =>
        setStoredWealthPlan(prev => update(normalizeWealthPlanSettings(prev)));

    // The first version of the Goal Pyramid kept its own goals: they join the others.
    useEffect(() => {
        const old = (storedWealthPlan as { goals?: { id: string; name: string; amount: number; targetDate?: string }[] } | null)?.goals;
        if (!old) return;
        const joined = old.map(g => makeToolGoal(g));
        setYnabGoals(prev => [...prev, ...joined.filter(g => !prev.some(x => x.id === g.id))]);
        setStoredPlannedForecastExpenses(prev => prev && followGoalsInForecast(prev, [], joined, [], []));
        setStoredWealthPlan(prev => normalizeWealthPlanSettings(prev));
    }, [storedWealthPlan, setYnabGoals, setStoredWealthPlan, setStoredPlannedForecastExpenses]);

    // Auto-seed the forecast planned expenses the first time forecastable YNAB
    // goals exist. Runs only while the stored value is null: once the user has
    // a list (even an emptied one) their edits are never overwritten — only the
    // explicit "Restore from YNAB Goals" button rebuilds it.
    useEffect(() => {
        if (storedPlannedForecastExpenses !== null) return;
        if (!ynabGoals.some(isForecastableYnabGoal)) return;
        setStoredPlannedForecastExpenses(buildPlannedForecastExpenses(ynabGoals, ynabGoalAllocations, portfolios));
    }, [storedPlannedForecastExpenses, ynabGoals, ynabGoalAllocations, portfolios, setStoredPlannedForecastExpenses]);

    // Expenses saved before the Forecast followed the goals (older version, restored backup).
    useEffect(() => {
        if (storedPlannedForecastExpenses === null) return;
        const aligned = alignForecastWithGoals(storedPlannedForecastExpenses, ynabGoals);
        if (aligned !== storedPlannedForecastExpenses) setStoredPlannedForecastExpenses(aligned);
    }, [storedPlannedForecastExpenses, ynabGoals, setStoredPlannedForecastExpenses]);

    // Rebuild from the stored YNAB goals — the enriched copy behind the YNAB
    // Goals view, holding the reviewed targets (parsed, YNAB-native or manually
    // overridden) and the portfolio allocations. No YNAB call: refreshing that
    // copy from YNAB is the Goals view's own sync.
    const restorePlannedForecastExpenses = (): PlannedForecastExpense[] => {
        const rebuilt = buildPlannedForecastExpenses(ynabGoals, ynabGoalAllocations, portfolios, storedPlannedForecastExpenses ?? []);
        setStoredPlannedForecastExpenses(rebuilt);
        return rebuilt;
    };
    // Ref so sync effect can read latest config without adding azureConfig to deps (avoids loop on lastSync)
    const azureConfigRef = useRef(azureConfig);
    // Timestamp of last restore to suppress the debounced post-restore upload
    const lastRestoreRef = useRef<number>(0);
    const syncDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const assetAllocationSettings = useMemo(
        () => normalizeAssetAllocationSettings(storedAssetAllocationSettings),
        [storedAssetAllocationSettings]
    );

    useEffect(() => { azureConfigRef.current = azureConfig; }, [azureConfig]);

    // One-shot cleanup of legacy Global Rebalancing storage key
    useEffect(() => {
        try {
            localStorage.removeItem('portfolio_global_rebalancing_v1');
        } catch {
            // ignore
        }
    }, []);

    /**
     * One-shot move of the parent/child ratio out of Global Rebalancing.
     *
     * It used to be implied there: a group's internal split was whatever its
     * members' individual targets normalized to. Now the split lives on the
     * portfolios and Global Rebalancing sizes the group as a whole, so the old
     * configuration is read once and rewritten in the new shape — the ratio a
     * user had is the ratio they keep.
     *
     * Members' target rows are then removed. Leaving them would be the one way
     * to double-count: the group row already carries the whole group's value,
     * so a member row beside it would ask the engine to fund the same money
     * twice.
     */
    useEffect(() => {
        if (portfolios.length === 0) return;
        try {
            if (localStorage.getItem(GROUP_RATIO_MIGRATION_KEY)) return;
        } catch {
            // Storage unavailable: run the migration, it is idempotent in effect.
        }

        const { groups } = buildPortfolioTree(portfolios);
        // The RAW stored object, not a normalized one: ratio weights are what
        // the shares are derived from, and normalization has already dropped
        // them by the time this runs.
        const raw = (storedAssetAllocationSettings ?? {}) as {
            portfolioTargets?: Record<string, { mode?: string; value?: number }>;
        };
        const rawTargets = raw.portfolioTargets ?? {};
        const sharesByPortfolio = new Map<string, number>();

        // Step 1 — the parent/child ratio, read off the members' old targets.
        // Inside a group those values were only ever used relatively: a
        // percentage, a euro amount and a ratio weight all say the same thing
        // once normalized over the members, so they ARE the shares.
        groups.forEach(group => {
            // Somebody has already set a ratio here: their choice wins.
            if (group.members.some(m => m.groupSharePercent !== undefined)) return;

            const covered = group.members
                .map(m => ({ member: m, cfg: rawTargets[m.id] }))
                .filter(({ cfg }) =>
                    !!cfg && (cfg.mode === 'percent' || cfg.mode === 'fixed' || cfg.mode === 'ratio'));
            if (covered.length < 2) return;

            const basisTotal = covered.reduce((sum, { cfg }) => sum + Math.max(0, cfg!.value ?? 0), 0);
            if (basisTotal <= 0) return;

            covered.forEach(({ member, cfg }) => {
                const share = (Math.max(0, cfg!.value ?? 0) / basisTotal) * 100;
                sharesByPortfolio.set(member.id, Math.round(share * 10) / 10);
            });
        });

        // Step 2 — ratio groups are gone; rewrite whatever used them.
        const migration = migrateRatioGroups(raw);
        const nextTargets = { ...migration.portfolioTargets };
        let changedTargets = migration.changed;

        // Step 3 — fold each group's member rows into one row for the group.
        // Leaving them would be the one way to double-count: the group row
        // already carries the whole group's value.
        groups.forEach(group => {
            const memberCfgs = group.members
                .map(m => nextTargets[m.id])
                .filter((cfg): cfg is PortfolioTargetConfig => !!cfg);
            if (memberCfgs.length === 0) return;

            const groupKey = `${MERGED_PORTFOLIO_PREFIX}${group.parent.id}`;
            const sumOf = (mode: PortfolioTargetConfig['mode']) =>
                memberCfgs.filter(c => c.mode === mode).reduce((sum, c) => sum + Math.max(0, c.value), 0);

            // The most specific statement wins: a percentage of the total, then
            // a euro amount, then "hold what you have".
            if (memberCfgs.some(c => c.mode === 'percent')) {
                nextTargets[groupKey] = { mode: 'percent', value: sumOf('percent') };
            } else if (memberCfgs.some(c => c.mode === 'fixed')) {
                nextTargets[groupKey] = { mode: 'fixed', value: sumOf('fixed') };
            } else if (memberCfgs.some(c => c.mode === 'locked')) {
                nextTargets[groupKey] = { mode: 'locked', value: 0 };
            }

            group.members.forEach(m => { delete nextTargets[m.id]; });
            changedTargets = true;
        });

        if (sharesByPortfolio.size > 0) {
            setPortfolios(prev => prev.map(p => (
                sharesByPortfolio.has(p.id)
                    ? { ...p, groupSharePercent: sharesByPortfolio.get(p.id) }
                    : p
            )));
        }
        if (changedTargets) {
            setStoredAssetAllocationSettings(prev => {
                const { liquidityTarget } = normalizeAssetAllocationSettings(prev);
                return liquidityTarget
                    ? { liquidityTarget, portfolioTargets: nextTargets }
                    : { portfolioTargets: nextTargets };
            });
        }
        if (migration.convertedFromRemainder.length > 0) {
            const names = migration.convertedFromRemainder
                .map(id => portfolios.find(p => p.id === id)?.name ?? id)
                .join(', ');
            console.info(
                `[asset-allocation] Ratio groups have been removed. ${names} used a "remainder" group, ` +
                'which stated no target of its own, so they are now Locked at their current value. ' +
                'Set a target for them on the Asset Allocation page.'
            );
        }
        try {
            localStorage.setItem(GROUP_RATIO_MIGRATION_KEY, '1');
        } catch {
            // ignore
        }
        // Runs on the first render that has portfolios; the storage flag stops
        // it ever running twice.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [portfolios.length]);

    /**
     * Drop group targets whose group no longer exists, and member targets that
     * a re-parenting has just brought inside one.
     *
     * Both would otherwise be invisible and still counted: the Global
     * Rebalancing table only renders rows for the groups and standalones that
     * exist today, so a stale key is a target nobody can see or clear.
     */
    useEffect(() => {
        if (portfolios.length === 0) return;
        const { groups } = buildPortfolioTree(portfolios);
        const liveGroupKeys = new Set(groups.map(g => `${MERGED_PORTFOLIO_PREFIX}${g.parent.id}`));
        const groupedMemberIds = new Set(groups.flatMap(g => g.members.map(m => m.id)));

        setStoredAssetAllocationSettings(prev => {
            const normalized = normalizeAssetAllocationSettings(prev);
            const nextTargets: Record<string, PortfolioTargetConfig> = {};
            let dropped = false;
            Object.entries(normalized.portfolioTargets).forEach(([id, cfg]) => {
                const stale = isMergedPortfolioId(id)
                    ? !liveGroupKeys.has(id)
                    : groupedMemberIds.has(id);
                if (stale) { dropped = true; return; }
                nextTargets[id] = cfg;
            });
            return dropped ? { ...normalized, portfolioTargets: nextTargets } : prev;
        });
    }, [portfolios, setStoredAssetAllocationSettings]);

    // Migrate portfolios to add order field if missing
    useEffect(() => {
        if (portfolios.length > 0) {
            const needsMigration = portfolios.some(p => p.order === undefined);
            if (needsMigration) {
                const migratedPortfolios = portfolios.map((p, index) => ({
                    ...p,
                    order: p.order ?? index
                }));
                setPortfolios(migratedPortfolios);
            }
        }
    }, []);

    // Socket & Modal State
    const updateClientRef = useRef<UpdateJobClient<UpdateItemEvent> | null>(null);
    const [isReconnecting, setIsReconnecting] = useState(false);
    const [isPriceModalOpen, setIsPriceModalOpen] = useState(false);
    const [priceUpdateItems, setPriceUpdateItems] = useState<PriceUpdateItem[]>([]);
    const [isUpdateComplete, setIsUpdateComplete] = useState(false);
    const [priceModalTitle, setPriceModalTitle] = useState('Updating Prices');

    // Buffers for history writes. useLocalStorage re-serializes (and, under
    // SLE, re-encrypts) the whole map on every set, so per-item writes during a
    // batch would be O(items × map size). Points accumulate here and flush with
    // a single setPriceHistory when the batch completes (or errors out).
    const historyBufferRef = useRef<Array<{ isin: string; points: PricePoint[]; granularity: 'D' | 'M'; priceBasis?: 'clean' | 'dirty' }>>([]);
    const snapshotBufferRef = useRef<Array<{ isin: string; price: number; date: string }>>([]);

    const flushSnapshotBuffer = () => {
        const snapshots = snapshotBufferRef.current;
        if (snapshots.length === 0) return;
        snapshotBufferRef.current = [];
        setPriceHistory(prev => {
            let next = prev;
            for (const { isin, price, date } of snapshots) {
                next = appendDailySnapshot(next, isin, price, date);
            }
            return next;
        });
    };

    const flushHistoryBuffer = () => {
        const batches = historyBufferRef.current;
        if (batches.length === 0) return;
        historyBufferRef.current = [];
        setPriceHistory(prev => {
            let next = prev;
            for (const { isin, points, granularity, priceBasis } of batches) {
                next = upsertTickerHistory(next, isin, points, { granularity, priceBasis });
            }
            return next;
        });
    };

    const applyPriceItem = ({ isin, success, data, error, cached }: UpdateItemEvent) => {
        // The server converts every foreign quote to EUR; a non-EUR currency
        // here means that conversion failed, and storing the number would
        // silently mix currencies in a portfolio valued entirely in euro.
        const wrongCurrency = success && !!data?.currency && data.currency !== 'EUR';
        const usable = success && !wrongCurrency;

        setPriceUpdateItems(prev => prev.map(item => {
            if (item.isin === isin) {
                return {
                    ...item,
                    status: usable ? 'success' : 'error',
                    price: data?.currentPrice,
                    currency: data?.currency,
                    sourceCurrency: data?.sourceCurrency,
                    fxRate: data?.fxRate,
                    spreadPercent: data?.spreadPercent,
                    volatility: data?.volatility,
                    indexationCoefficient: data?.indexationCoefficient,
                    error: wrongCurrency
                        ? `Price is in ${data.currency} and could not be converted to EUR`
                        : error,
                    cached: !!cached
                };
            }
            return item;
        }));

        if (usable && data && data.currentPrice) {
            const lastUpdated = data.lastUpdated || new Date().toISOString();
            updateMarketData(isin, data.currentPrice, lastUpdated, { spreadPercent: data.spreadPercent, volatility: data.volatility, indexationCoefficient: data.indexationCoefficient });
            // Accumulate today's point so every regular price update also
            // grows the local history (CPRAM only ever grows this way).
            snapshotBufferRef.current.push({
                isin,
                price: data.currentPrice,
                date: lastUpdated.slice(0, 10),
            });
        }
    };

    const applyHistoryItem = ({ isin, success, data, error, cached }: UpdateItemEvent) => {
        // Same currency guard as price updates: a series the server couldn't
        // convert must not be merged into the ticker's euro history.
        const wrongCurrency = success && !!data?.currency && data.currency !== 'EUR';
        const usable = success && !wrongCurrency;

        setPriceUpdateItems(prev => prev.map(item => {
            if (item.isin === isin) {
                const lastPoint = data?.points?.[data.points.length - 1];
                return {
                    ...item,
                    status: usable ? 'success' : 'error',
                    price: lastPoint?.price,
                    currency: data?.currency,
                    sourceCurrency: data?.sourceCurrency,
                    fxRate: data?.fxRate,
                    fxBasis: data?.fxBasis,
                    pointsCount: data?.points?.length,
                    error: wrongCurrency
                        ? `History is in ${data.currency} and could not be converted to EUR`
                        : error,
                    cached: !!cached
                };
            }
            return item;
        }));

        if (usable && Array.isArray(data?.points) && data.points.length > 0) {
            historyBufferRef.current.push({
                isin,
                points: data.points.map((p: { date: string; price: number }) => [p.date, p.price] as PricePoint),
                granularity: data.granularity === 'M' ? 'M' : 'D',
                priceBasis: data.priceBasis,
            });
        }
    };

    // Price/history updates run on the server; this only follows them, and picks
    // them up again after the browser suspended (or reloaded) the page.
    useEffect(() => {
        // WebSocket first (polling as fallback): it always opens a new connection,
        // while a polling request may be sent down an idle one that died during
        // the suspension and hang there until the connect timeout.
        const socket = io(window.location.origin, { transports: ['websocket', 'polling'], tryAllTransports: true });
        const client = new UpdateJobClient<UpdateItemEvent>(socket, {
            onProgress: (isin, status) => setPriceUpdateItems(prev => prev.map(item =>
                item.isin === isin ? { ...item, status } : item
            )),
            onItem: (kind, item) => kind === 'price' ? applyPriceItem(item) : applyHistoryItem(item),
            onEnd: (_kind, error) => {
                flushSnapshotBuffer();
                flushHistoryBuffer();
                if (error) {
                    console.error('Update ended with an error:', error);
                    setPriceUpdateItems(prev => prev.map(item =>
                        (item.status === 'pending' || item.status === 'processing')
                            ? { ...item, status: 'error', error }
                            : item
                    ));
                }
                setIsUpdateComplete(true);
            },
            onReconnecting: setIsReconnecting,
            onRestored: (kind, isins) => {
                setPriceModalTitle(kind === 'price' ? 'Updating Prices' : 'Updating Price History');
                setPriceUpdateItems(isins.map(isin => ({
                    isin,
                    label: assetSettings.find(a => a.ticker === isin)?.label,
                    status: 'pending',
                })));
                setIsUpdateComplete(false);
                setIsPriceModalOpen(true);
            },
        }, { storage: sessionStorage, isHidden: () => document.hidden });
        updateClientRef.current = client;

        const onVisible = () => { if (!document.hidden) client.wake(); };
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('pageshow', onVisible);

        return () => {
            document.removeEventListener('visibilitychange', onVisible);
            window.removeEventListener('pageshow', onVisible);
            client.dispose();
            updateClientRef.current = null;
            socket.close();
        };
        // One connection for the provider's lifetime; the handlers only use state setters and refs.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Migration Effect 3: Migrate free-text portfolios to Portfolio entities
    useEffect(() => {
        let portfoliosChanged = false;
        let transactionsChanged = false;
        const newPortfolios = [...portfolios];
        const newTransactions = [...transactions];

        const uniquePortfolioNames = Array.from(new Set(transactions.map(t => (t as any).portfolio).filter(Boolean))) as string[];

        uniquePortfolioNames.forEach(name => {
            // Check if portfolio already exists by name
            let portfolio = newPortfolios.find(p => p.name === name);

            if (!portfolio) {
                // Create new portfolio
                portfolio = {
                    id: String(Date.now() + Math.random()),
                    name: name,
                    description: 'Migrated from transaction',
                    order: newPortfolios.length
                };
                newPortfolios.push(portfolio);
                portfoliosChanged = true;
                console.log(`Created migrated portfolio: ${name}`);
            }
        });

        // Link transactions to portfolio IDs
        newTransactions.forEach((t, index) => {
            if ((t as any).portfolio && !t.portfolioId) {
                const portfolio = newPortfolios.find(p => p.name === (t as any).portfolio);
                if (portfolio) {
                    newTransactions[index] = {
                        ...t,
                        portfolioId: portfolio.id,
                        // Clear legacy field to prevent resurrection during migration checks
                        portfolio: undefined
                    } as any;
                    transactionsChanged = true;
                }
            }
        });

        if (portfoliosChanged) {
            setPortfolios(newPortfolios);
        }
        if (transactionsChanged) {
            setTransactions(newTransactions);
        }
    }, [transactions, portfolios, setPortfolios, setTransactions]);

    // Migration Effect 4: Migrate free-text brokers to Broker entities
    useEffect(() => {
        let brokersChanged = false;
        let transactionsChanged = false;
        const newBrokers = [...brokers];
        const newTransactions = [...transactions];

        // 1. Find all unique broker names from transactions that don't have brokerId yet
        const uniqueBrokerNames = Array.from(new Set(
            transactions
                .filter(t => (t as any).broker && !t.brokerId)
                .map(t => (t as any).broker)
        )) as string[];

        uniqueBrokerNames.forEach(name => {
            // Check if broker already exists by name
            let broker = newBrokers.find(b => b.name === name);

            if (!broker) {
                // Create new broker
                broker = {
                    id: String(Date.now() + Math.random()), // Simple ID generation
                    name: name,
                    description: 'Migrated from transaction',
                    currentLiquidity: undefined,
                    minLiquidityPercentage: undefined
                };
                newBrokers.push(broker);
                brokersChanged = true;
                console.log(`Created migrated broker: ${name}`);
            }
        });

        // 2. Link transactions to broker IDs
        newTransactions.forEach((t, index) => {
            if ((t as any).broker && !t.brokerId) {
                const broker = newBrokers.find(b => b.name === (t as any).broker);
                if (broker) {
                    newTransactions[index] = {
                        ...t,
                        brokerId: broker.id,
                        // Clear legacy field
                        broker: undefined
                    } as any;
                    transactionsChanged = true;
                }
            }
        });

        if (brokersChanged) {
            setBrokers(newBrokers);
        }
        if (transactionsChanged) {
            setTransactions(newTransactions);
        }
    }, [transactions, brokers, setBrokers, setTransactions]);

    // Migration Effect: Transform old Targets (global %) to AssetSettings + Portfolio Allocations
    useEffect(() => {
        if (oldTargets.length > 0 && assetSettings.length === 0) {
            console.log('Migrating Global Targets to AssetSettings and Portfolio Allocations...');

            // 1. Convert Targets to AssetSettings (strip %)
            const newSettings: AssetDefinition[] = oldTargets.map(t => ({
                ticker: t.ticker,
                label: t.label,
                assetClass: t.assetClass,
                assetSubClass: t.assetSubClass,
                source: t.source
            }));
            setAssetSettings(newSettings);

            // 2. Move % to Portfolios
            const newPortfolios = [...portfolios];
            let portfoliosChanged = false;

            // If no portfolios exist, create Main
            if (newPortfolios.length === 0) {
                newPortfolios.push({
                    id: 'main',
                    name: 'Main Portfolio',
                    description: 'Default portfolio',
                    allocations: {},
                    order: 0
                });
                portfoliosChanged = true;
            }

            // Apply global % to ALL portfolios (as a safe default start)
            newPortfolios.forEach((p, idx) => {
                const allocations = { ...p.allocations };
                let pChanged = false;
                oldTargets.forEach(t => {
                    if (t.targetPercentage !== undefined && t.targetPercentage > 0) {
                        if (allocations[t.ticker] === undefined) {
                            allocations[t.ticker] = t.targetPercentage;
                            pChanged = true;
                        }
                    }
                });

                if (pChanged || !p.allocations) {
                    newPortfolios[idx] = { ...p, allocations };
                    portfoliosChanged = true;
                }
            });

            if (portfoliosChanged) {
                setPortfolios(newPortfolios);
            }

            setOldTargets([]);
        }
    }, [oldTargets, assetSettings, portfolios, setAssetSettings, setPortfolios, setOldTargets]);

    // Migration Effect 2: Move assetClass/assetSubClass from Transactions to AssetSettings
    useEffect(() => {
        let settingsChanged = false;
        const newSettings = [...assetSettings];

        const uniqueTickers = Array.from(new Set(transactions.map(t => t.ticker)));

        uniqueTickers.forEach(ticker => {
            const settingIndex = newSettings.findIndex(t => t.ticker === ticker);
            // Look for existing class in transactions (take last one as source of truth)
            const lastTx = [...transactions].reverse().find(t => t.ticker === ticker && (t as any).assetClass);

            if (lastTx && (lastTx as any).assetClass) {
                if (settingIndex === -1) {
                    newSettings.push({
                        ticker,
                        source: 'ETF',
                        assetClass: (lastTx as any).assetClass as AssetClass,
                        assetSubClass: (lastTx as any).assetSubClass as AssetSubClass
                    });
                    settingsChanged = true;
                } else {
                    if (!newSettings[settingIndex].assetClass) {
                        newSettings[settingIndex] = {
                            ...newSettings[settingIndex],
                            assetClass: (lastTx as any).assetClass as AssetClass,
                            assetSubClass: (lastTx as any).assetSubClass as AssetSubClass
                        };
                        settingsChanged = true;
                    }
                }
            }
        });

        if (settingsChanged) {
            setAssetSettings(newSettings);
        }
    }, [transactions, assetSettings, setAssetSettings]);

    // Migration Effect 5: broker ↔ YNAB account mappings became budget-qualified.
    // Legacy entries stored a bare account id, which belonged to the only budget
    // configured at the time — the current primary one. Runs only when a legacy
    // entry is actually present, so it never touches already-migrated data.
    useEffect(() => {
        const hasLegacyEntry = Object.values(ynabAccountMappings).some(v => typeof v === 'string');
        if (!hasLegacyEntry) return;
        const budgetId = ynabConfig?.budgetId;
        if (!budgetId) return;
        setYnabAccountMappings(prev => normalizeYnabAccountMappings(prev, budgetId));
    }, [ynabAccountMappings, ynabConfig?.budgetId, setYnabAccountMappings]);

    // Migration Effect 6: the spending history became keyed by budget id. The
    // legacy bare array was always the primary budget's, so it moves under that
    // key. Without a configured budget there is nothing to attribute it to — the
    // history is local-only and a single sync rebuilds it, so it is dropped.
    useEffect(() => {
        if (!Array.isArray(storedYnabSpendingHistory)) return;
        const legacy = storedYnabSpendingHistory;
        const budgetId = ynabConfig?.budgetId;
        setStoredYnabSpendingHistory(legacy.length > 0 && budgetId ? { [budgetId]: legacy } : {});
    }, [storedYnabSpendingHistory, ynabConfig?.budgetId, setStoredYnabSpendingHistory]);

    const ynabSpendingHistoryByBudget = useMemo<YnabSpendingHistoryByBudget>(
        () => (Array.isArray(storedYnabSpendingHistory) ? {} : storedYnabSpendingHistory),
        [storedYnabSpendingHistory],
    );

    // Budget the Summary analyses: the explicit pick when it is still reachable
    // with the current token, the primary budget otherwise.
    const ynabSummaryBudgetId = useMemo<string | null>(() => {
        if (!ynabConfig) return null;
        const picked = ynabConfig.summaryBudgetId;
        if (!picked) return ynabConfig.budgetId;
        const known = ynabConfig.budgets;
        if (known && known.length > 0 && !known.some(b => b.id === picked)) return ynabConfig.budgetId;
        return picked;
    }, [ynabConfig]);

    const ynabSpendingHistory = useMemo<YnabMonthSnapshot[]>(
        () => (ynabSummaryBudgetId ? ynabSpendingHistoryByBudget[ynabSummaryBudgetId] ?? [] : []),
        [ynabSpendingHistoryByBudget, ynabSummaryBudgetId],
    );

    // Last sync of the selected budget, derived from the snapshots themselves:
    // every sync refetches the 2 most recent months, so this always advances.
    const ynabSpendingLastSyncAt = useMemo<string | null>(() => {
        let latest: string | null = null;
        for (const snap of ynabSpendingHistory) {
            if (snap.syncedAt && (latest === null || snap.syncedAt > latest)) latest = snap.syncedAt;
        }
        return latest;
    }, [ynabSpendingHistory]);

    // Everything a backup carries — the Azure blob and the JSON file alike, so
    // the two cannot drift apart. Add a new persisted, synced state here (and
    // to BackupData / parseBackupData / importData), not in each caller.
    const currentBackupData = (): BackupData => buildBackupData({
        transactions, assetSettings, portfolios, brokers, marketData,
        assetAllocationSettings: storedAssetAllocationSettings,
        macroAllocations, goalAllocations, goals,
        aggregateExcludedTickers, goalModeTargets, goalFlowPortfolioStates,
        ynabMappings,
        ynabFundingSettings,
        ynabAccountMappings,
        ynabGoals,
        ynabGoalAllocations,
        ynabMacroMappings,
        ynabBudgetOwners,
        ynabTrackingConfig,
        ynabWriteLog,
        ynabGoalQuotes,
        operations,
        ynabGoalsGroupId: ynabConfig?.goalsGroupId,
        ynabGoalsGroupName: ynabConfig?.goalsGroupName,
        ynabLastGoalsSyncAt: ynabConfig?.lastGoalsSyncAt,
        virtualBonds,
        freeCommissionPeriods,
        plannedForecastExpenses: storedPlannedForecastExpenses,
        assetScope,
        homeChartMode,
        people,
        pacPlans,
        pacExecutions,
        securityBufferSettings: storedSecurityBufferSettings,
        wealthPlanSettings: storedWealthPlan,
    });

    // What this device knows of the copy on Azure; the ref too, for a check
    // running before the next render.
    const noteAzureCopy = (patch: Partial<AzureConfig>) => {
        azureConfigRef.current = { ...azureConfigRef.current, ...patch };
        setAzureConfig(prev => ({ ...prev, ...patch }));
    };

    const uploadBackup = async (data: BackupData) => {
        const config = azureConfigRef.current;
        const payload: SyncPayload = { syncVersion: 1, syncTimestamp: new Date().toISOString(), ...data };
        const encrypted = await encrypt(JSON.stringify(payload), config.passphrase);
        const modified = await uploadToAzure(config.sasUrl, encrypted) ?? (await readAzureCopy(config.sasUrl)).modified;
        noteAzureCopy({ lastSync: new Date().toISOString(), knownCopy: modified ?? undefined, syncedHash: await backupFingerprint(data) });
        return encrypted.byteLength;
    };

    /**
     * Another device has written a newer copy: one of the two has to go, and
     * only the user knows which. Asked once at a time: whoever else is waiting
     * to upload gets the same answer. Anything but a choice leaves both alone.
     */
    const newerCopyQuestion = useRef<Promise<'restored' | 'replace' | 'unanswered'> | null>(null);
    const askAboutNewerCopy = (modified: string | null, data: BackupData) => {
        newerCopyQuestion.current ??= (async () => {
            const { syncedHash } = azureConfigRef.current;
            const unsynced = !isEmptyBackup(data) && syncedHash !== undefined && syncedHash !== await backupFingerprint(data);
            const result = await Swal.fire({
                title: 'Remote data is more recent',
                text: `Another device updated the copy on Azure${modified ? ` on ${new Date(modified).toLocaleString('en-GB')}` : ''}. `
                    + (unsynced ? 'This device also has changes that are not there: restoring drops them, keeping them replaces the newer copy.' : 'Restore it here, or replace it with the data of this device?'),
                icon: unsynced ? 'warning' : 'question',
                showCancelButton: true, allowOutsideClick: false, allowEscapeKey: false,
                confirmButtonText: 'Restore from Azure', cancelButtonText: 'Replace with this device',
            });
            if (result.isConfirmed) {
                const restored = await restoreFromAzure();
                if (!restored.ok) void Swal.fire({ title: 'Error', text: restored.error, icon: 'error' });
                return restored.ok ? 'restored' as const : 'unanswered' as const;
            }
            return result.dismiss === Swal.DismissReason.cancel ? 'replace' as const : 'unanswered' as const;
        })().finally(() => { newerCopyQuestion.current = null; });
        return newerCopyQuestion.current;
    };

    /** Uploads, unless the copy there is newer and the user does not want it replaced. */
    const syncIfNotNewer = async (data: BackupData, opts: { evenIfSame?: boolean } = {}): Promise<'uploaded' | 'same' | 'restored' | 'unanswered'> => {
        const remote = await readAzureCopy(azureConfigRef.current.sasUrl);
        const state = azureCopyState(remote, azureConfigRef.current);
        if (state === 'newer') {
            const answer = await askAboutNewerCopy(remote.modified, data);
            if (answer !== 'replace') return answer;
        } else if (state === 'known' && !opts.evenIfSame && azureConfigRef.current.syncedHash === await backupFingerprint(data)) return 'same';
        await uploadBackup(data);
        return 'uploaded';
    };

    // Debounced Azure sync: fires 3s after any portfolio data change
    // azureConfig intentionally excluded from deps to avoid loop when lastSync updates
    useEffect(() => {
        const config = azureConfigRef.current;
        if (!config.enabled || !config.sasUrl || !config.passphrase) return;

        if (syncDebounceRef.current) clearTimeout(syncDebounceRef.current);

        syncDebounceRef.current = setTimeout(async () => {
            const data = currentBackupData();
            // Just restored: what is here now is what the copy holds.
            if (Date.now() - lastRestoreRef.current < 5000) {
                noteAzureCopy({ syncedHash: await backupFingerprint(data) });
                return;
            }
            if (isEmptyBackup(data)) return;
            try {
                setAzureSyncing(true);
                await syncIfNotNewer(data);
            } catch (e) {
                const error = e instanceof Error ? e : new Error(String(e));
                console.error(`[Azure Sync] Error at ${new Date().toISOString()}:`, {
                    message: error.message,
                    stack: error.stack,
                    payloadSize: JSON.stringify(data).length,
                });
            } finally {
                setAzureSyncing(false);
            }
        }, 3000);

        return () => { if (syncDebounceRef.current) clearTimeout(syncDebounceRef.current); };
    }, [transactions, assetSettings, portfolios, brokers, marketData,
        storedAssetAllocationSettings, macroAllocations, goalAllocations, goals, aggregateExcludedTickers, goalModeTargets, goalFlowPortfolioStates, ynabMappings, ynabFundingSettings, ynabAccountMappings,
        ynabGoals, ynabGoalAllocations, ynabMacroMappings, ynabBudgetOwners, ynabTrackingConfig, ynabWriteLog, ynabGoalQuotes, operations, ynabConfig?.goalsGroupId, ynabConfig?.goalsGroupName, ynabConfig?.lastGoalsSyncAt, virtualBonds, freeCommissionPeriods, storedPlannedForecastExpenses, assetScope, homeChartMode, people, pacPlans, pacExecutions, storedSecurityBufferSettings, storedWealthPlan]);

    // On opening, and on coming back to a page left open (a phone keeps it for
    // days): has another device written a newer copy? The sync above then finds
    // the same question already open, and waits for its answer.
    const checkNewerCopy = async () => {
        const config = azureConfigRef.current;
        if (!config.enabled || !config.sasUrl || !config.passphrase) return;
        try {
            const remote = await readAzureCopy(config.sasUrl);
            if (azureCopyState(remote, azureConfigRef.current) !== 'newer') return;
            const data = currentBackupData();
            if (await askAboutNewerCopy(remote.modified, data) === 'replace' && !isEmptyBackup(data)) await uploadBackup(data);
        } catch (e) {
            console.error(`[Azure Startup Sync] Error at ${new Date().toISOString()}:`, { message: e instanceof Error ? e.message : String(e) });
        }
    };
    const checkNewerCopyRef = useRef(checkNewerCopy);
    useEffect(() => { checkNewerCopyRef.current = checkNewerCopy; });
    useEffect(() => {
        void checkNewerCopyRef.current();
        const onVisible = () => { if (document.visibilityState === 'visible') void checkNewerCopyRef.current(); };
        document.addEventListener('visibilitychange', onVisible);
        return () => document.removeEventListener('visibilitychange', onVisible);
    }, []);

    const updateMarketData = (ticker: string, price: number, lastUpdated: string, extra?: { spreadPercent?: number | null; volatility?: number | null; indexationCoefficient?: number | null }) => {
        setMarketData(prev => ({
            ...prev,
            [ticker.toUpperCase()]: {
                price,
                lastUpdated,
                spreadPercent: extra?.spreadPercent ?? undefined,
                volatility: extra?.volatility ?? undefined,
                indexationCoefficient: extra?.indexationCoefficient ?? undefined
            }
        }));
    };

    const addPortfolio = (portfolio: Portfolio) => {
        setPortfolios(prev => {
            const newPortfolio = {
                ...portfolio,
                order: portfolio.order !== undefined ? portfolio.order : prev.length
            };
            return [...prev, newPortfolio];
        });
    };

    const updatePortfolio = (portfolio: Portfolio) => {
        setPortfolios(prev => prev.map(p => p.id === portfolio.id ? portfolio : p));
    };

    const deletePortfolio = (id: string) => {
        const portfolioToDelete = portfolios.find(p => p.id === id);
        const nameToDelete = portfolioToDelete?.name;

        setPortfolios(prev => prev.filter(p => p.id !== id));
        setStoredAssetAllocationSettings(prev => {
            const normalized = normalizeAssetAllocationSettings(prev);
            const { [id]: _removed, ...rest } = normalized.portfolioTargets;
            return { ...normalized, portfolioTargets: rest };
        });
        // Also clear the legacy 'portfolio' field to prevent the migration effect from re-creating it
        setTransactions(prev => prev.map(t =>
            (t.portfolioId === id || (nameToDelete && (t as any).portfolio === nameToDelete))
                ? { ...t, portfolioId: undefined, portfolio: undefined } as any
                : t
        ));
        // Clean up liquidity allocations referencing this portfolio from all brokers
        setBrokers(prev => prev.map(b => {
            if (!b.liquidityAllocations || !b.liquidityAllocations[id]) return b;
            const { [id]: _, ...rest } = b.liquidityAllocations;
            return { ...b, liquidityAllocations: Object.keys(rest).length > 0 ? rest : undefined };
        }));
        // Clean up YNAB goal allocations pointing at this portfolio
        setYnabGoalAllocations(prev => prev.filter(a => a.portfolioId !== id));
    };

    const addBroker = (broker: Broker) => {
        setBrokers(prev => [...prev, broker]);
    };

    const updateBroker = (broker: Broker) => {
        setBrokers(prev => prev.map(b => b.id === broker.id ? broker : b));
    };

    const syncLinkedBrokerMinimums = (values: Record<string, number | null>) => {
        setBrokers(prev => {
            let changed = false;
            const next = prev.map(b => {
                if (!b.minLiquidityLinked || !(b.id in values)) return b;
                const linked = values[b.id];
                const manual = b.minLiquidityManual;
                const target: Pick<Broker, 'minLiquidityType' | 'minLiquidityAmount' | 'minLiquidityPercentage'> = linked !== null
                    ? { minLiquidityType: 'fixed', minLiquidityAmount: Math.round(linked * 100) / 100, minLiquidityPercentage: undefined }
                    : { minLiquidityType: manual?.type ?? 'fixed', minLiquidityAmount: manual?.amount, minLiquidityPercentage: manual?.percentage };
                if (b.minLiquidityType === target.minLiquidityType
                    && Math.abs((b.minLiquidityAmount ?? 0) - (target.minLiquidityAmount ?? 0)) < 0.01
                    && (b.minLiquidityPercentage ?? null) === (target.minLiquidityPercentage ?? null)) return b;
                changed = true;
                return { ...b, ...target };
            });
            return changed ? next : prev;
        });
    };

    const deleteBroker = (id: string) => {
        setBrokers(prev => prev.filter(b => b.id !== id));
        // Clean up _CASH_ ticker entries from portfolio allocations referencing this broker
        const cashTicker = `_CASH_${id}`;
        setPortfolios(prev => prev.map(p => {
            if (!p.allocations || !(cashTicker in p.allocations)) return p;
            const { [cashTicker]: _, ...rest } = p.allocations;
            return { ...p, allocations: rest };
        }));
        // Free-buy promo lists are broker-specific — drop this broker's entries
        setFreeCommissionPeriods(prev => prev.filter(p => p.brokerId !== id));
        // Release the YNAB account this broker was mapped to
        setYnabAccountMappings(prev => {
            if (!(id in prev)) return prev;
            const { [id]: _, ...rest } = prev;
            return rest;
        });
    };

    // ── People (household members attributable to personal brokers) ──
    const addPerson = (name: string) => {
        const trimmed = name.trim();
        if (!trimmed) return;
        setPeople(prev => [...prev, { id: `person-${Date.now()}`, name: trimmed, order: prev.length }]);
    };

    const renamePerson = (id: string, name: string) => {
        const trimmed = name.trim();
        if (!trimmed) return;
        setPeople(prev => prev.map(p => (p.id === id ? { ...p, name: trimmed } : p)));
    };

    // Deleting a person leaves their brokers personal but unattributed (so they
    // stay in the counts) and drops any scope exclusion referencing them.
    const deletePerson = (id: string) => {
        setPeople(prev => prev.filter(p => p.id !== id));
        setBrokers(prev => prev.map(b => (b.ownerId === id ? { ...b, ownerId: undefined } : b)));
        setAssetScope(prev => {
            if (!prev.excludedPersonIds?.includes(id)) return prev;
            return { ...prev, excludedPersonIds: prev.excludedPersonIds.filter(pid => pid !== id) };
        });
    };

    const addGoal = (goal: Goal) => {
        setGoals(prev => [...prev, goal]);
    };

    const updateGoal = (goal: Goal) => {
        setGoals(prev => prev.map(g => g.id === goal.id ? goal : g));
    };

    const deleteGoal = (id: string) => {
        setGoals(prev => prev.filter(g => g.id !== id));
        // Clear goalId from portfolios referencing this goal
        setPortfolios(prev => prev.map(p =>
            p.goalId === id ? { ...p, goalId: undefined } : p
        ));
    };

    const updatePortfolioTarget = (portfolioId: string, target: PortfolioTargetConfig | null) => {
        setStoredAssetAllocationSettings(prev => {
            const normalized = normalizeAssetAllocationSettings(prev);
            const nextTargets = { ...normalized.portfolioTargets };
            if (target === null) {
                delete nextTargets[portfolioId];
            } else {
                nextTargets[portfolioId] = target;
            }
            return { ...normalized, portfolioTargets: nextTargets };
        });
    };

    const updateLiquidityTarget = (target: LiquidityTargetConfig | undefined) => {
        setStoredAssetAllocationSettings(prev => {
            const normalized = normalizeAssetAllocationSettings(prev);
            if (!target) {
                const { liquidityTarget: _removed, ...rest } = normalized;
                return { ...rest };
            }
            return { ...normalized, liquidityTarget: target };
        });
    };

    const resetAssetAllocationSettings = () => {
        setStoredAssetAllocationSettings({ portfolioTargets: {} });
    };

    /**
     * Mirror new trades on broker cash: a Sell deposits its proceeds on the
     * broker's account, a Buy consumes them. The user only adjusts liquidity
     * manually for external movements (deposits raise it, expenses lower it).
     * Applied on insertion only — deleting/editing an old transaction is data
     * cleanup and must not move today's cash. Virtual tickers (_CASH_/_VBOND_
     * placeholders) and income directions (Coupon/Dividend) are excluded.
     */
    const applyTradeCashToBrokers = (txs: Transaction[]) => {
        const deltaByBroker = new Map<string, number>();
        for (const tx of txs) {
            const direction = tx.direction || 'Buy';
            if (direction !== 'Buy' && direction !== 'Sell') continue;
            if (!tx.brokerId || tx.ticker.startsWith('_')) continue;
            const cost = (Number(tx.amount) || 0) * (Number(tx.price) || 0);
            if (cost <= 0) continue;
            const delta = direction === 'Sell' ? cost : -cost;
            deltaByBroker.set(tx.brokerId, (deltaByBroker.get(tx.brokerId) || 0) + delta);
        }
        if (deltaByBroker.size === 0) return;
        setBrokers(prev => prev.map(b => {
            const delta = deltaByBroker.get(b.id);
            if (!delta) return b;
            return { ...b, currentLiquidity: Math.round(((b.currentLiquidity || 0) + delta) * 100) / 100 };
        }));
    };

    const addTransaction = (transaction: Transaction) => {
        setTransactions((prev) => [...prev, transaction]);
        applyTradeCashToBrokers([transaction]);
    };

    const deleteTransaction = (id: string) => {
        setTransactions((prev) => prev.filter((t) => t.id !== id));
    };

    /**
     * `skipCashSync` is for callers that know the cash effect better than the
     * per-trade rule does — Fund Relocation prices the tax, the commissions and
     * the wire between brokers, and applies the exact figures itself through
     * `adjustBrokerLiquidity`. Letting the gross sync run as well would move the
     * money twice.
     */
    const addTransactionsBulk = (newTransactions: Transaction[], opts?: { skipCashSync?: boolean }) => {
        setTransactions((prev) => [...prev, ...newTransactions]);
        if (!opts?.skipCashSync) applyTradeCashToBrokers(newTransactions);
    };

    /**
     * Moves cash in or out of brokers by delta. Used for the movements no single
     * trade explains: the capital-gains tax and the fees a sale leaves behind,
     * and a transfer between two brokers — which is cash changing hands and
     * never a transaction.
     */
    const adjustBrokerLiquidity = (deltas: Record<string, number>) => {
        const entries = Object.entries(deltas).filter(([, v]) => Number.isFinite(v) && v !== 0);
        if (entries.length === 0) return;
        const byId = new Map(entries);
        setBrokers(prev => prev.map(b => {
            const delta = byId.get(b.id);
            if (!delta) return b;
            return { ...b, currentLiquidity: Math.round(((b.currentLiquidity || 0) + delta) * 100) / 100 };
        }));
    };

    // ── PAC (piano di accumulo) auto-tracking ───────────────────────────
    const addPacPlan = (plan: PacPlan) => {
        setPacPlans(prev => [...prev, plan]);
    };

    const updatePacPlan = (plan: PacPlan) => {
        setPacPlans(prev => prev.map(p => p.id === plan.id ? plan : p));
    };

    const deletePacPlan = (id: string) => {
        setPacPlans(prev => prev.filter(p => p.id !== id));
        setPacExecutions(prev => prev.filter(e => e.planId !== id));
    };

    /**
     * Moves `delta` EUR in/out of a broker's reserved allocation for a
     * portfolio. liquidityAllocations is a reserved SUBSET of currentLiquidity
     * (see injectCashAssets), so this only ever re-labels cash that
     * applyTradeCashToBrokers already accounted for — never double-counted.
     * Applied by delta (not overwrite) so it composes safely with manual edits
     * from the Broker form and with PAC undo.
     */
    const parkResidue = (brokerId: string, portfolioId: string, delta: number) => {
        if (!delta) return;
        setBrokers(prev => prev.map(b => {
            if (b.id !== brokerId) return b;
            const current = b.liquidityAllocations?.[portfolioId] ?? 0;
            const next = Math.max(0, Math.round((current + delta) * 100) / 100);
            const allocations = { ...(b.liquidityAllocations ?? {}) };
            if (next === 0) {
                delete allocations[portfolioId];
            } else {
                allocations[portfolioId] = next;
            }
            return { ...b, liquidityAllocations: Object.keys(allocations).length > 0 ? allocations : undefined };
        }));
    };

    const confirmPacInstalment = (planId: string, dueDate: string, opts?: { manualPrice?: number }): { ok: boolean; error?: string } => {
        const plan = pacPlans.find(p => p.id === planId);
        if (!plan) return { ok: false, error: 'Plan not found' };

        let price: number | undefined;
        let priceSource: 'history' | 'manual' | undefined;
        if (opts?.manualPrice !== undefined && opts.manualPrice > 0) {
            price = opts.manualPrice;
            priceSource = 'manual';
        } else {
            const detailed = priceAtDetailed(priceHistory[plan.ticker.toUpperCase()], dueDate);
            if (detailed) {
                price = detailed.price;
                priceSource = 'history';
            }
        }
        if (price === undefined) return { ok: false, error: 'price-missing' };

        const broker = brokers.find(b => b.id === plan.brokerId);
        const carryIn = carryInFor(plan, pacExecutions, dueDate);
        const math = computeInstalment({ plan, price, carryIn, broker });

        const transactionId = crypto.randomUUID();
        addTransaction({
            id: transactionId,
            ticker: plan.ticker,
            amount: math.quantity,
            price,
            date: dueDate,
            direction: 'Buy',
            portfolioId: plan.portfolioId,
            brokerId: plan.brokerId,
            freeCommission: math.fee === 0 ? true : undefined,
        });

        parkResidue(plan.brokerId, plan.portfolioId, math.parkedDelta);

        setPacExecutions(prev => [
            ...prev.filter(e => !(e.planId === planId && e.dueDate === dueDate)),
            {
                planId, dueDate,
                transactionId,
                executedDate: dueDate,
                price,
                quantity: math.quantity,
                cost: math.fee,
                carryIn,
                carryOut: math.carryOut,
                parkedDelta: math.parkedDelta,
                priceSource,
                confirmedAt: new Date().toISOString(),
            },
        ]);

        return { ok: true };
    };

    const confirmPacPortfolioInstalment = (planId: string, dueDate: string, result: PortfolioInstalment): { ok: boolean; error?: string } => {
        const plan = pacPlans.find(p => p.id === planId);
        if (!plan) return { ok: false, error: 'Plan not found' };
        if (result.orders.length === 0) return { ok: false, error: 'Nothing to buy' };
        const txs: Transaction[] = result.orders.map(o => ({
            id: crypto.randomUUID(),
            ticker: o.ticker,
            amount: o.quantity,
            price: o.price,
            date: dueDate,
            direction: 'Buy',
            portfolioId: plan.portfolioId,
            brokerId: plan.brokerId,
            freeCommission: o.fee === 0 ? true : undefined,
        }));
        addTransactionsBulk(txs);
        parkResidue(plan.brokerId, plan.portfolioId, result.parkedDelta);
        setPacExecutions(prev => [
            ...prev.filter(e => !(e.planId === planId && e.dueDate === dueDate)),
            {
                planId, dueDate,
                transactionId: txs[0].id,
                transactionIds: txs.map(t => t.id),
                orders: result.orders.map(o => ({ ticker: o.ticker, quantity: o.quantity, price: o.price })),
                executedDate: dueDate,
                cost: result.fees,
                carryIn: result.carryIn,
                carryOut: result.carryOut,
                parkedDelta: result.parkedDelta,
                confirmedAt: new Date().toISOString(),
            },
        ]);
        return { ok: true };
    };

    const skipPacInstalment = (planId: string, dueDate: string) => {
        setPacExecutions(prev => [
            ...prev.filter(e => !(e.planId === planId && e.dueDate === dueDate)),
            { planId, dueDate, skipped: true, confirmedAt: new Date().toISOString() },
        ]);
    };

    const unskipPacInstalment = (planId: string, dueDate: string) => {
        setPacExecutions(prev => prev.filter(e => !(e.planId === planId && e.dueDate === dueDate && e.skipped)));
    };

    const undoPacInstalment = (planId: string, dueDate: string): { ok: boolean } => {
        const execution = pacExecutions.find(e => e.planId === planId && e.dueDate === dueDate && !e.skipped);
        if (!execution) return { ok: false };
        const plan = pacPlans.find(p => p.id === planId);
        const ids = execution.transactionIds ?? (execution.transactionId ? [execution.transactionId] : []);
        ids.forEach(id => deleteTransaction(id));
        // Mirrors deleteTransaction's own rule (cash deltas from a deleted trade
        // are not reverted); the parked residue is PAC-only bookkeeping though,
        // so reversing it here is safe and keeps the broker allocation correct.
        if (plan && execution.parkedDelta) {
            parkResidue(plan.brokerId, plan.portfolioId, -execution.parkedDelta);
        }
        setPacExecutions(prev => prev.filter(e => !(e.planId === planId && e.dueDate === dueDate)));
        return { ok: true };
    };

    const backfillTickerHistory = async (
        ticker: string,
        source: PriceSource,
        beginDate?: string
    ): Promise<{ ok: boolean; error?: string }> => {
        try {
            const results = await fetchAssetHistory([{ isin: ticker, source, beginDate }], privateTierKey.trim() || undefined);
            const result = results[0];
            if (!result || !result.success || !result.data) {
                return { ok: false, error: result?.error || 'No history available' };
            }
            // Only euro series belong in the local history (see the socket handler).
            if (result.data.currency && result.data.currency !== 'EUR') {
                return { ok: false, error: `History is in ${result.data.currency} and could not be converted to EUR` };
            }
            const points: PricePoint[] = result.data.points.map(p => [p.date, p.price]);
            setPriceHistory(prev => upsertTickerHistory(prev, ticker, points, {
                granularity: result.data!.granularity,
                priceBasis: result.data!.priceBasis,
            }));
            return { ok: true };
        } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
    };

    const updateAssetSettings =(ticker: string, source?: PriceSource, label?: string, assetClass?: AssetClass, assetSubClass?: AssetSubClass) => {
        setAssetSettings((prev) => {
            const exists = prev.find(t => t.ticker === ticker);

            if (exists) {
                return prev.map(t => t.ticker === ticker ? {
                    ...t,
                    source: source || t.source,
                    label: label !== undefined ? label : t.label,
                    assetClass: assetClass || t.assetClass,
                    assetSubClass: assetSubClass || t.assetSubClass
                } : t);
            }
            return [...prev, { ticker, source: source || 'ETF', label, assetClass, assetSubClass }];
        });
    };

    const updatePortfolioAllocation = (portfolioId: string, ticker: string, percentage: number) => {
        setPortfolios(prev => prev.map(p => {
            if (p.id === portfolioId) {
                const newAllocations = { ...(p.allocations || {}) };
                if (percentage > 0) {
                    newAllocations[ticker] = percentage;
                } else {
                    delete newAllocations[ticker];
                }
                return { ...p, allocations: newAllocations };
            }
            return p;
        }));
    };

    // Switching to 'amount' seeds each row's € target from what its weight is
    // worth today, so the switch itself plans no trade; switching back keeps
    // the derived weights and leaves the € targets stored for a later return.
    const setPortfolioTargetMode = (portfolioId: string, mode: PortfolioTargetUnit) => {
        setPortfolios(prev => prev.map(p => {
            if (p.id !== portfolioId) return p;
            if (mode === 'percent') return { ...p, targetMode: 'percent' };
            const hasAmounts = Object.values(p.amountTargets || {}).some(v => v > 0);
            if (hasAmounts) return { ...p, targetMode: 'amount' };
            const value = portfolioCurrentValue.get(p.id) || 0;
            const amountTargets: Record<string, number> = {};
            Object.entries(p.allocations || {}).forEach(([key, pct]) => {
                if (pct > 0) amountTargets[key] = Math.round(value * pct / 100);
            });
            return { ...p, targetMode: 'amount', amountTargets };
        }));
    };

    const updatePortfolioAmountTarget = (portfolioId: string, key: string, amount: number) => {
        setPortfolios(prev => prev.map(p => {
            if (p.id !== portfolioId) return p;
            const amountTargets = { ...(p.amountTargets || {}) };
            if (amount > 0) amountTargets[key] = amount;
            else delete amountTargets[key];
            return { ...p, amountTargets };
        }));
    };

    // Amount-mode portfolios keep `allocations` as the weights their € targets
    // imply, so every view that reads weights (charts, merged groups, Fund
    // Relocation) sees the right mix. Goal allocations and virtual bonds can
    // move a target from outside the portfolio, hence an effect rather than a
    // recompute inside each setter; it only writes when the weights differ.
    useEffect(() => {
        const stale = portfolios.some(p => p.targetMode === 'amount' &&
            !sameAllocations(p.allocations || {}, derivePercentAllocations(resolveAmountTargets(p, ynabGoalAllocations, ynabGoals, virtualBonds))));
        if (!stale) return;
        setPortfolios(prev => prev.map(p => {
            if (p.targetMode !== 'amount') return p;
            const derived = derivePercentAllocations(resolveAmountTargets(p, ynabGoalAllocations, ynabGoals, virtualBonds));
            return sameAllocations(p.allocations || {}, derived) ? p : { ...p, allocations: derived };
        }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [portfolios, ynabGoalAllocations, ynabGoals, virtualBonds]);

    const upsertAllocationGroup = (portfolioId: string, group: AllocationGroup) => {
        setPortfolios(prev => prev.map(p => {
            if (p.id !== portfolioId) return p;
            const existing = p.allocationGroups || [];
            const idx = existing.findIndex(g => g.id === group.id);
            const groups = idx >= 0
                ? existing.map(g => g.id === group.id ? group : g)
                : [...existing, group];
            // Members live under the group, never as standalone allocation keys.
            const allocations = { ...(p.allocations || {}) };
            const amountTargets = { ...(p.amountTargets || {}) };
            group.members.forEach(m => {
                delete allocations[m]; delete allocations[m.toUpperCase()];
                delete amountTargets[m]; delete amountTargets[m.toUpperCase()];
            });
            return { ...p, allocationGroups: groups, allocations, amountTargets };
        }));
    };

    const deleteAllocationGroup = (portfolioId: string, groupId: string) => {
        setPortfolios(prev => prev.map(p => {
            if (p.id !== portfolioId) return p;
            const groups = (p.allocationGroups || []).filter(g => g.id !== groupId);
            const { [groupId]: _removed, ...allocations } = (p.allocations || {});
            return { ...p, allocationGroups: groups, allocations };
        }));
    };

    const updateMacroAllocation = (allocations: MacroAllocation) => {
        setMacroAllocations(allocations);
    };

    const updateGoalAllocation = (allocations: GoalAllocation) => {
        setGoalAllocations(allocations);
    };

    // Deprecated adapter
    const updateTarget = (ticker: string, percentage: number, source?: 'ETF' | 'MOT', label?: string, assetClass?: AssetClass, assetSubClass?: AssetSubClass) => {
        updateAssetSettings(ticker, source, label, assetClass, assetSubClass);
        if (percentage > 0) {
            console.warn('updateTarget called with percentage - ambiguous portfolio! Ignoring percentage.', percentage);
        }
    };

    const resetPortfolio = () => {
        setTransactions([]);
        setAssetSettings([]);
        setAssetSettings([]);
        setPortfolios([]);
        setBrokers([]);
        setMarketData({});
        setStoredAssetAllocationSettings({ portfolioTargets: {} });
        setOldTargets([]);
        setMacroAllocations({});
        setGoalAllocations({});
        setGoals([]);
        setPriceHistory({});
        setBrokerCashHistory({});
        setVirtualBonds([]);
        // Placements name the portfolios just deleted.
        updateWealthPlan(prev => ({ ...prev, placements: {} }));
    };

    const refreshPrices = async () => {
        // Calculate active assets dynamically to ensure we get current quantities
        const { assets } = calculateAssets(transactions, assetSettings, marketData);

        // Filter: Only include assets with quantity >= 1
        // User Requirement: "quantità residua di almeno 1 o superiore"
        const activeAssets = assets.filter(a => a.quantity > 0);

        // Also fetch prices for tickers that are allocated (>= 1%) but not held —
        // directly in a portfolio's allocations, or as a member of an allocated
        // group. Without their market price the rebalancer can't compute buys for
        // an unheld target (the group/ticker would show "Blocked").
        const heldTickers = new Set(activeAssets.map(a => a.ticker.toUpperCase()));
        const allocatedUnheld = new Set<string>();
        const addUnheld = (ticker: string) => {
            const t = ticker.toUpperCase();
            if (!t || isCashTicker(t) || isGroupKey(t) || isVirtualBondTicker(t) || heldTickers.has(t)) return;
            allocatedUnheld.add(ticker);
        };
        portfolios.forEach(p => {
            const allocs = p.allocations || {};
            const groupById = Object.fromEntries((p.allocationGroups || []).map(g => [g.id, g]));
            Object.entries(allocs).forEach(([key, perc]) => {
                if ((perc || 0) < 1) return;
                if (isGroupKey(key)) {
                    groupById[key]?.members.forEach(addUnheld);
                } else {
                    addUnheld(key);
                }
            });
        });

        if (activeAssets.length === 0 && allocatedUnheld.size === 0) {
            // Optional: Notify user that no assets met criteria?
            // For now, just return to avoid socket error on empty list.
            console.log('No assets with quantity >= 1 found for update.');
            return;
        }

        const trimmedKey = privateTierKey.trim();

        // Without a private-tier key the update runs on the limited public tier
        // (shared concurrency cap + up-to-one-day cached prices). Warn first.
        if (!trimmedKey) {
            const confirm = await Swal.fire({
                title: 'Limited public-tier update',
                html: `<p style="text-align:left;font-size:0.9rem">You don't have a <b>Private Update Price</b> key configured.</p>
                       <p style="text-align:left;font-size:0.9rem;color:#b45309">This feature is strongly limited on the public tier: prices are throttled and served from a shared cache, so the data you get back may be <b>delayed by up to a day</b>.</p>
                       <p style="text-align:left;font-size:0.9rem">Add a private-tier key in Settings for unlimited, real-time updates.</p>`,
                icon: 'warning',
                showCancelButton: true,
                confirmButtonText: 'Update anyway',
                cancelButtonText: 'Cancel',
            });
            if (!confirm.isConfirmed) return;
        }

        // Prepare tokens from active assets + allocated-but-unheld tickers
        const tokenTickers = [
            ...activeAssets.filter(a => !isVirtualBondTicker(a.ticker)).map(a => a.ticker),
            ...Array.from(allocatedUnheld),
        ];
        const tokens = tokenTickers.map(ticker => {
            const setting = assetSettings.find(t => t.ticker === ticker);
            return {
                isin: ticker,
                source: setting?.source || 'ETF'
            };
        });

        // Initialize Modal State
        const initialItems: PriceUpdateItem[] = tokens.map(t => ({
            isin: t.isin,
            label: assetSettings.find(a => a.ticker === t.isin)?.label,
            status: 'pending'
        }));

        setPriceModalTitle('Updating Prices');
        setPriceUpdateItems(initialItems);
        setIsUpdateComplete(false);
        setIsPriceModalOpen(true);

        updateClientRef.current?.start('price', tokens, trimmedKey || undefined);
    };

    const refreshHistory = async () => {
        const { assets } = calculateAssets(transactions, assetSettings, marketData);
        const activeAssets = assets.filter(a => a.quantity > 0);
        if (activeAssets.length === 0) {
            console.log('No assets with quantity >= 1 found for history update.');
            return;
        }

        const trimmedKey = privateTierKey.trim();
        if (!trimmedKey) {
            const confirm = await Swal.fire({
                title: 'Limited public-tier update',
                html: `<p style="text-align:left;font-size:0.9rem">You don't have a <b>Private Update Price</b> key configured.</p>
                       <p style="text-align:left;font-size:0.9rem;color:#b45309">On the public tier history requests are throttled and served from a shared cache, so the data may be <b>delayed by up to a day</b>.</p>`,
                icon: 'warning',
                showCancelButton: true,
                confirmButtonText: 'Update anyway',
                cancelButtonText: 'Cancel',
            });
            if (!confirm.isConfirmed) return;
        }

        // Backfill each asset from a year before its first purchase, so that even
        // the first buy can be measured against the high that preceded it (see
        // purchaseTiming.ts). The server falls back to one year ago when a ticker
        // has no Buy transaction.
        const tokens = activeAssets.filter(a => !isVirtualBondTicker(a.ticker)).map(asset => {
            const setting = assetSettings.find(t => t.ticker === asset.ticker);
            const buyDates = transactions
                .filter(t => t.ticker === asset.ticker && t.direction === 'Buy' && t.date)
                .map(t => t.date.slice(0, 10));
            const beginDate = buyDates.length > 0 ? highWindowStart(buyDates.sort()[0]) : undefined;
            return {
                isin: asset.ticker,
                source: setting?.source || 'ETF',
                beginDate,
            };
        });

        const initialItems: PriceUpdateItem[] = tokens.map(t => ({
            isin: t.isin,
            label: assetSettings.find(a => a.ticker === t.isin)?.label,
            status: 'pending'
        }));

        setPriceModalTitle('Updating Price History');
        setPriceUpdateItems(initialItems);
        setIsUpdateComplete(false);
        setIsPriceModalOpen(true);

        updateClientRef.current?.start('history', tokens, trimmedKey || undefined);
    };

    const importPriceHistory = (history: PriceHistoryMap, mode: 'merge' | 'replace'): boolean => {
        try {
            if (!history || typeof history !== 'object' || Array.isArray(history)) return false;
            setPriceHistory(prev => mergeHistoryMaps(prev, history, mode));
            return true;
        } catch (e) {
            console.error('Failed to import price history', e);
            return false;
        }
    };

    // Market data enriched with the freshest local-history close, so the
    // Dashboard values assets with the same price the Performance view uses.
    // Unresolved virtual bonds get a synthetic €1/unit price (matching the
    // parking convention) so they carry a price > 0 and participate in
    // rebalancing — the Action column then reads as euros to allocate.
    const effectiveMarketData = useMemo(() => {
        const base = mergeLatestCloses(marketData, priceHistory);
        const now = new Date().toISOString();
        const withVBonds = { ...base };
        virtualBonds
            .filter(vb => !vb.resolvedIsin)
            .forEach(vb => {
                withVBonds[getVirtualBondTicker(vb.id)] = { price: 1, lastUpdated: now };
            });
        return withVBonds;
    }, [marketData, priceHistory, virtualBonds]);

    const effectiveAssetSettings = useMemo(() => {
        const vbondDefs: AssetDefinition[] = virtualBonds
            .filter(vb => !vb.resolvedIsin)
            .map(vb => {
                const monthsToMaturity = Math.max(0,
                    (new Date(vb.targetMaturityDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24 * 30)
                );
                const subClass: AssetSubClass = monthsToMaturity <= 24 ? 'Short' : monthsToMaturity <= 84 ? 'Medium' : 'Long';
                return {
                    ticker: getVirtualBondTicker(vb.id),
                    label: vb.label,
                    assetClass: 'Bond' as const,
                    assetSubClass: subClass,
                };
            });
        return [...assetSettings, ...vbondDefs];
    }, [assetSettings, virtualBonds]);

    // Derive Assets and Summary
    const { assets, summary } = useMemo(() => {
        return calculateAssets(transactions, effectiveAssetSettings, effectiveMarketData);
    }, [transactions, effectiveAssetSettings, effectiveMarketData]);

    // Allocations on a parent/child group or a whole portfolio, as € on what is held.
    // In here `ynabGoalAllocations` is what is stored; everyone else reads these.
    const memberGoalAllocations = useMemo(() => splitGroupAllocations({
        allocations: ynabGoalAllocations, portfolios, goals: ynabGoals,
        holdingsOf: id => {
            const portfolio = portfolios.find(p => p.id === id);
            return portfolio ? groupHoldings(portfolio, { transactions, assetSettings: effectiveAssetSettings, marketData: effectiveMarketData, virtualBonds, brokers }) : [];
        },
        horizonYears: wealthPlanSettings.horizonYears, now: new Date(),
    }), [ynabGoalAllocations, portfolios, ynabGoals, transactions, effectiveAssetSettings, effectiveMarketData, virtualBonds, brokers, wealthPlanSettings.horizonYears]);

    // ── Asset scope: filter out family/illiquid/per-person brokers when toggled off ──
    const excludedBrokerIds = useMemo(
        () => getExcludedBrokerIds(brokers, assetScope),
        [brokers, assetScope]
    );

    const hasScopeFlaggedBrokers = useMemo(() => hasScopeFlags(brokers), [brokers]);

    // Transactions without a brokerId can't be attributed → always included.
    const scopedTransactions = useMemo(
        () => excludedBrokerIds.size === 0
            ? transactions
            : transactions.filter(t => !t.brokerId || !excludedBrokerIds.has(t.brokerId)),
        [transactions, excludedBrokerIds]
    );

    const scopedBrokers = useMemo(
        () => excludedBrokerIds.size === 0
            ? brokers
            : brokers.filter(b => !excludedBrokerIds.has(b.id)),
        [brokers, excludedBrokerIds]
    );

    const { assets: scopedAssets, summary: scopedSummary } = useMemo(() => {
        if (excludedBrokerIds.size === 0) return { assets, summary };
        return calculateAssets(scopedTransactions, effectiveAssetSettings, effectiveMarketData);
    }, [excludedBrokerIds, scopedTransactions, effectiveAssetSettings, effectiveMarketData, assets, summary]);

    const updateTransaction = (updatedTransaction: Transaction) => {
        setTransactions((prev) => prev.map((t) => (t.id === updatedTransaction.id ? updatedTransaction : t)));
    };

    const updateTransactionsBulk = (ids: string[], updates: Partial<Transaction>) => {
        setTransactions((prev) => prev.map((t) => {
            if (ids.includes(t.id)) {
                return { ...t, ...updates };
            }
            return t;
        }));
    };

    const loadMockData = () => {
        const timestamp = new Date().toISOString();
        const pIdMain = 'mock-p-main';
        const pIdMainTilt = 'mock-p-main-tilt';
        const pIdBonds = 'mock-p-bonds';
        const pIdSafe = 'mock-p-safe';
        const pIdLadder = 'mock-p-ladder';
        const pIdPension = 'mock-p-pension';

        // 1. Define Assets — ETFs and bond ETFs only (no crypto by design),
        // plus one single BTP on the MOT for the goal-matching portfolio.
        const mockAssets = [
            // Growth (Stocks)
            { ticker: 'IE00B4L5Y983', name: 'iShares Core MSCI World', class: 'Stock', subClass: 'International', source: 'ETF', goal: 'Growth' }, // SWDA
            { ticker: 'IE00BKM4GZ66', name: 'iShares Core MSCI EM IMI', class: 'Stock', subClass: 'International', source: 'ETF', goal: 'Growth' }, // EMIM
            { ticker: 'IE00B3RBWM25', name: 'Vanguard FTSE All-World', class: 'Stock', subClass: 'International', source: 'ETF', goal: 'Growth' }, // VWRL

            // Security (Bonds, medium duration)
            { ticker: 'IE00BDBRDM35', name: 'iShares Glb Agg Bond EUR-H', class: 'Bond', subClass: 'Medium', source: 'ETF', goal: 'Security' }, // AGGH

            // Protection (Long-duration govt bonds + short-term EUR overnight)
            { ticker: 'IE00B1FZS798', name: 'iShares Euro Govt Bond 15-30yr', class: 'Bond', subClass: 'Long', source: 'ETF', goal: 'Protection' }, // IGLT (Proxy)
            { ticker: 'LU0290358497', name: 'Xtrackers II EUR Overnight Rate', class: 'Bond', subClass: 'Short', source: 'ETF', goal: 'Protection' }, // XEON

            // Pension fund held at the illiquid mock broker (scope-flag coverage)
            { ticker: 'COMETA-CRESCITA', name: 'Cometa Crescita (TFR)', class: 'PensionFund', subClass: 'Balanced', source: 'COMETA', goal: 'Security' },

            // Single BTP held to maturity (MOT: price per 100 nominal, €1,000 lots)
            { ticker: 'IT0005534141', name: 'BTP Dec-2027', class: 'Bond', subClass: 'Short', source: 'MOT', goal: 'Security' },
        ];

        // 2. Generate Transactions (History)
        const ONE_DAY = 24 * 60 * 60 * 1000;
        const today = Date.now();
        const txs: any[] = [];
        let idCounter = 1;

        const addTx = (pid: string, ticker: string, dateOffsetDays: number, amount: number, price: number, direction: 'Buy' | 'Sell', broker: string) => {
            txs.push({
                id: `mock-tx-${idCounter++}`,
                portfolioId: pid,
                ticker,
                date: new Date(today - (dateOffsetDays * ONE_DAY)).toISOString().split('T')[0],
                amount,
                price,
                direction,
                broker
            });
        };

        // --- SCENARIO 1: Main Strategy (Growth parent — core ETF holdings) ---
        // SWDA: Regular Accumulation
        addTx(pIdMain, 'IE00B4L5Y983', 365, 300, 78.50, 'Buy', 'Degiro');
        addTx(pIdMain, 'IE00B4L5Y983', 180, 50, 84.20, 'Buy', 'Degiro');
        addTx(pIdMain, 'IE00B4L5Y983', 30, 20, 92.10, 'Buy', 'Degiro');

        // EMIM: Weighted Average Test (Buy -> Sell Half -> Buy)
        addTx(pIdMain, 'IE00BKM4GZ66', 200, 100, 25.00, 'Buy', 'Degiro');
        addTx(pIdMain, 'IE00BKM4GZ66', 100, 50, 28.00, 'Sell', 'Degiro');
        addTx(pIdMain, 'IE00BKM4GZ66', 10, 50, 30.00, 'Buy', 'Degiro');

        // --- SCENARIO 2: Main Strategy — Tactical Tilt (Growth child of pIdMain) ---
        // Child portfolio shares the Growth goal but tilts toward developed-world
        // dividend exposure via VWRL and emerging markets via EMIM.
        addTx(pIdMainTilt, 'IE00B3RBWM25', 120, 40, 105.00, 'Buy', 'Trade Republic');
        addTx(pIdMainTilt, 'IE00BKM4GZ66', 50, 30, 28.50, 'Buy', 'Degiro');

        // --- SCENARIO 3: Bond Allocation (Security — global aggregate bonds) ---
        addTx(pIdBonds, 'IE00BDBRDM35', 90, 500, 4.80, 'Buy', 'Trade Republic');

        // --- SCENARIO 4: Safety Net (Protection — long-duration & overnight) ---
        // Held for the whole year of the charts, so the net worth line shows the
        // regular savings rather than one large deposit.
        addTx(pIdSafe, 'LU0290358497', 365, 450, 139.50, 'Buy', 'Directa');
        addTx(pIdSafe, 'IE00B1FZS798', 120, 50, 180.00, 'Buy', 'Directa');

        // --- SCENARIO 4b: Scope flags coverage ---
        // Family joint-account holding (broker b4, familyAsset) and an illiquid
        // pension fund position (broker b5, illiquid) — both togglable in the
        // counting views via the asset-scope chips.
        addTx(pIdMain, 'IE00B3RBWM25', 150, 30, 108.00, 'Buy', 'Conto Cointestato');
        addTx(pIdPension, 'COMETA-CRESCITA', 180, 500, 26.00, 'Buy', 'Fondo Pensione');

        // --- SCENARIO 4c: Goal Ladder (targets in €, asset-liability matching) ---
        // 3 lots (€3,000 nominal) of a BTP covering the house deposit, some
        // overnight cash with a manual target, and a virtual bond (below) that
        // already holds part of the wedding + sabbatical money.
        addTx(pIdLadder, 'IT0005534141', 150, 30, 98.60, 'Buy', 'Directa');
        addTx(pIdLadder, 'LU0290358497', 40, 20, 141.20, 'Buy', 'Directa');

        // --- SCENARIO 5: Feature coverage transactions ---
        // Free-commission Buy (Trade Republic style)
        txs.push({
            id: `mock-tx-${idCounter++}`,
            portfolioId: pIdMain,
            ticker: 'IE00B4L5Y983',
            date: new Date(today - (15 * ONE_DAY)).toISOString().split('T')[0],
            amount: 10,
            price: 93.00,
            direction: 'Buy',
            brokerId: 'b3',
            freeCommission: true
        } as any);

        // Dividend on VWRL (exercises Dividend income path on the Tilt child)
        txs.push({
            id: `mock-tx-${idCounter++}`,
            portfolioId: pIdMainTilt,
            ticker: 'IE00B3RBWM25',
            date: new Date(today - (45 * ONE_DAY)).toISOString().split('T')[0],
            amount: 1,
            price: 42.75, // EUR total dividend
            direction: 'Dividend',
            brokerId: 'b1'
        } as any);

        // Coupon on AGGH (bond income)
        txs.push({
            id: `mock-tx-${idCounter++}`,
            portfolioId: pIdBonds,
            ticker: 'IE00BDBRDM35',
            date: new Date(today - (75 * ONE_DAY)).toISOString().split('T')[0],
            amount: 1,
            price: 28.50, // EUR total coupon
            direction: 'Coupon',
            brokerId: 'b3'
        } as any);

        // Current-month Buy at Trade Republic covered by the free-buy promo but
        // saved WITHOUT the Free flag → exercises the "Missing Free flag?"
        // warning in the transaction list.
        txs.push({
            id: `mock-tx-${idCounter++}`,
            portfolioId: pIdMain,
            ticker: 'IE00B4L5Y983',
            date: new Date(today - (3 * ONE_DAY)).toISOString().split('T')[0],
            amount: 5,
            price: 94.80,
            direction: 'Buy',
            brokerId: 'b3'
        } as any);

        // Virtual-bond parking: cash parked on the _VBOND_ placeholder (price 1)
        // while waiting to concretize it into a real ISIN.
        txs.push({
            id: `mock-tx-${idCounter++}`,
            portfolioId: pIdSafe,
            ticker: getVirtualBondTicker('mock-vb-1'),
            date: new Date(today - (20 * ONE_DAY)).toISOString().split('T')[0],
            amount: 3000,
            price: 1,
            direction: 'Buy',
            brokerId: 'b2'
        } as any);
        txs.push({
            id: `mock-tx-${idCounter++}`,
            portfolioId: pIdLadder,
            ticker: getVirtualBondTicker('mock-vb-2'),
            date: new Date(today - (25 * ONE_DAY)).toISOString().split('T')[0],
            amount: 2000,
            price: 1,
            direction: 'Buy',
            brokerId: 'b2'
        } as any);

        // 3. Create Settings
        const newSettings: AssetDefinition[] = mockAssets.map(m => ({
            ticker: m.ticker,
            source: m.source as any,
            label: m.name,
            assetClass: m.class as AssetClass,
            assetSubClass: m.subClass as AssetSubClass
        }));

        // 4. Goals
        const mockGoals: Goal[] = [
            { id: 'goal-growth', title: 'Growth', description: 'Long-term capital appreciation', order: 1 },
            { id: 'goal-protection', title: 'Protection', description: 'Capital preservation and emergency fund', order: 2 },
            { id: 'goal-security', title: 'Security', description: 'Stable income and low volatility', order: 3 }
        ];

        // 5. Portfolios & Allocations
        // Parent-child pair (pIdMain → pIdMainTilt) both have populated allocations
        // and real transactions so nested rendering can be exercised end-to-end.
        const portfoliosList: Portfolio[] = [
            {
                id: pIdMain,
                name: 'Main Strategy',
                // Parent/child ratio over the three members of the group, set
                // from the Portfolios page: the core, its tactical tilt, and the
                // rolling bond sleeve.
                groupSharePercent: 75,
                description: 'Core developed + emerging stocks (Growth parent)',
                goalId: 'goal-growth',
                order: 0,
                liquidity: 2000,
                // SWDA + VWRL are interchangeable world-equity holdings collapsed
                // into one "World Equity" market group with a single 70% target;
                // EMIM keeps its own 30% standalone target. New money buys SWDA
                // first (priority order); VWRL is flagged noBuy so it is never
                // topped up — only held / trimmed — demonstrating intra-group rules.
                allocations: {
                    '_GRP_world': 70,   // World Equity group (SWDA + VWRL)
                    'IE00BKM4GZ66': 30  // EMIM
                },
                allocationGroups: [
                    {
                        id: '_GRP_world',
                        label: 'World Equity',
                        members: ['IE00B4L5Y983', 'IE00B3RBWM25'], // SWDA (buy-first), VWRL
                        memberRules: { 'IE00B3RBWM25': { noBuy: true } }
                    }
                ]
            },
            {
                id: pIdMainTilt,
                name: 'Main Strategy — Tactical Tilt',
                description: 'Nested Growth sub-portfolio tilting toward EM + dividend ETF',
                goalId: 'goal-growth',
                parentId: pIdMain,
                groupSharePercent: 20,
                order: 1,
                // Weighted allocation group: instead of priority order, buys and
                // sells keep VWRL/EMIM close to their intra-group weight %.
                allocations: {
                    '_GRP_tilt': 100
                },
                allocationGroups: [
                    {
                        id: '_GRP_tilt',
                        label: 'EM + Dividend Tilt',
                        members: ['IE00B3RBWM25', 'IE00BKM4GZ66'], // VWRL, EMIM
                        memberRules: {
                            'IE00B3RBWM25': { weight: 60 },
                            'IE00BKM4GZ66': { weight: 40 }
                        }
                    }
                ]
            },
            {
                id: pIdBonds,
                name: 'Bond Allocation',
                description: 'Rolling aggregate bond sleeve inside the Growth core — Security, shaded toward Growth',
                // A CHILD whose goal differs from its parent's, which is the
                // ordinary case rather than a mistake: a rolling bond ETF has no
                // maturity to hold to, so it behaves like Security shaded toward
                // Growth. It counts at the parent's level in the pyramid and is
                // drawn there in a lighter tint, naming Security on hover.
                goalId: 'goal-security',
                parentId: pIdMain,
                groupSharePercent: 5,
                order: 2,
                // Single-broker portfolio: the full rebalance prices every leg
                // against Trade Republic's commission plan and checks its cash
                // (Main Strategy is left multi-broker on purpose).
                preferredBrokerId: 'b3',
                allocations: {
                    'IE00BDBRDM35': 100 // AGGH
                }
            },
            {
                id: pIdSafe,
                name: 'Safety Net',
                description: 'Long-duration govt bonds + EUR overnight (Protection)',
                goalId: 'goal-protection',
                order: 3,
                preferredBrokerId: 'b2',
                // 20% reserved for a virtual bond placeholder: a ladder rung
                // waiting to be concretized into a real BTP near its maturity.
                allocations: {
                    'LU0290358497': 50, // XEON
                    'IE00B1FZS798': 30, // IGLT
                    [getVirtualBondTicker('mock-vb-1')]: 20
                }
            },
            {
                id: pIdLadder,
                name: 'Goal Ladder',
                description: 'Dated goals matched to bonds held to maturity (targets in €)',
                goalId: 'goal-security',
                order: 4,
                preferredBrokerId: 'b2',
                liquidity: 5000,
                // Asset-liability matching: each row must reach a € amount. The
                // BTP and the 2029 virtual bond take theirs from the YNAB goals
                // pinned to them (see the goal allocations below); XEON has a
                // manual one. The weights are derived from these by the context.
                targetMode: 'amount',
                amountTargets: { 'LU0290358497': 5000 },
                allocations: {}
            },
            {
                // Held only at the illiquid broker, on its own so that no other
                // portfolio's rebalance proposes to sell it.
                id: pIdPension,
                name: 'Pension Fund',
                description: 'COMETA — locked until retirement',
                goalId: 'goal-security',
                order: 5,
                allocations: { 'COMETA-CRESCITA': 100 }
            }
        ];

        // 5a. Brokers — defined here (rather than inline in setBrokers below) so
        // the PAC block can park its rounding residue on the right one. Two of
        // them are remunerated, so "Update liquidity" has interest to credit.
        const remunerationStart = new Date(today);
        remunerationStart.setMonth(remunerationStart.getMonth() - 5);
        const remunerationStartIso = remunerationStart.toISOString().split('T')[0];
        const mockBrokers: Broker[] = [
            {
                id: 'b1',
                name: 'Degiro',
                description: 'Main Broker',
                ownerId: 'person-a',
                commissionType: 'fixed',
                commissionFixed: 2.5,
                currentLiquidity: 6000,
                // Cash of the Main Strategy: what its "Buy only" can spend.
                liquidityAllocations: { [pIdMain]: 2000 },
                // A percent wire fee with a floor and a cap: the shape that makes
                // one big transfer cheaper than several small ones.
                transferCost: { type: 'percent', percent: 0.1, min: 1, max: 5 }
            },
            {
                id: 'b2',
                name: 'Directa',
                description: 'Italian Broker',
                ownerId: 'person-b',
                commissionType: 'percent',
                commissionPercent: 0.19,
                commissionMin: 2.95,
                commissionMax: 19,
                currentLiquidity: 8000,
                minLiquidityType: 'fixed',
                minLiquidityAmount: 5000,
                liquidityAllocations: { [pIdSafe]: 5000 }
            },
            {
                id: 'b3',
                name: 'Trade Republic',
                description: 'Savings Plans',
                ownerId: 'person-a',
                commissionType: 'fixed',
                commissionFixed: 1,
                currentLiquidity: 500,
                remuneration: {
                    annualRatePercent: 2,
                    frequency: 'monthly',
                    creditDay: 1,
                    baseType: 'capped',
                    baseCap: 50000,
                    withholdingPercent: 26,
                    startDate: remunerationStartIso,
                }
            },
            {
                id: 'b4',
                name: 'Conto Cointestato',
                description: 'Family investments (spouse joint account)',
                familyAsset: true,
                currentLiquidity: 6000,
                remuneration: {
                    annualRatePercent: 1.5,
                    frequency: 'quarterly',
                    creditDay: 15,
                    baseType: 'percent',
                    basePercent: 60,
                    withholdingPercent: 26,
                    startDate: remunerationStartIso,
                }
            },
            {
                // The current account the wires leave from: a broker like any
                // other, with no commission plan (it trades nothing) and a flat
                // SEPA fee on the money it sends out.
                id: 'b6',
                name: 'Conto Corrente',
                description: 'Everyday bank account — funds the brokers',
                ownerId: 'person-a',
                currentLiquidity: 12000,
                minLiquidityAmount: 2000,
                minLiquidityType: 'fixed',
                transferCost: { type: 'fixed', fixed: 0.95 }
            },
            {
                id: 'b5',
                name: 'Fondo Pensione',
                description: 'COMETA — TFR + employer contributions',
                illiquid: true
            }
        ];

        // 5. Market Data (Soft Mocks for immediate display)
        // spreadPercent / volatility mimic the supplemental data that "Update
        // Price" extracts when the source exposes it (null spread for bonds
        // priced on MIL). Volatility feeds the Forecast's per-portfolio estimate.
        const mockPrices = {
            'IE00B4L5Y983': { price: 95.50, lastUpdated: timestamp, spreadPercent: 0.03, volatility: 14.2 }, // Profit
            'IE00BKM4GZ66': { price: 31.20, lastUpdated: timestamp, spreadPercent: 0.08, volatility: 16.8 }, // Profit
            'IE00B3RBWM25': { price: 115.00, lastUpdated: timestamp, spreadPercent: 0.05, volatility: 13.5 }, // Profit
            'IE00BDBRDM35': { price: 5.10, lastUpdated: timestamp, spreadPercent: 0.06, volatility: 5.1 },  // Profit
            'IE00B1FZS798': { price: 175.50, lastUpdated: timestamp, spreadPercent: null, volatility: 11.0 }, // Loss
            'LU0290358497': { price: 142.10, lastUpdated: timestamp, spreadPercent: 0.02, volatility: 0.4 },  // Profit
            'COMETA-CRESCITA': { price: 28.40, lastUpdated: timestamp, spreadPercent: null, volatility: null }, // Pension fund (illiquid broker)
            'IT0005534141': { price: 99.80, lastUpdated: timestamp, spreadPercent: 0.15, volatility: 1.8 } // BTP on the MOT (price per 100)
        };

        // 5b. Price History — daily close series from a year before each asset's first
        // purchase to today, ending exactly at the current mock price so the Dashboard
        // (which values non-clean tickers at the latest close) stays consistent
        // with the Performance net-worth chart. The long govt bond is marked
        // 'clean' (corso secco) to exercise the accrued-interest caveat badge.
        const histConfig: Record<string, { days: number; start: number; end: number; vol: number; basis?: 'clean' | 'dirty' }> = {
            'IE00B4L5Y983': { days: 365, start: 78.50, end: 95.50, vol: 0.012 },
            'IE00BKM4GZ66': { days: 200, start: 25.00, end: 31.20, vol: 0.015 },
            'IE00B3RBWM25': { days: 120, start: 105.00, end: 115.00, vol: 0.011 },
            'IE00BDBRDM35': { days: 90, start: 4.80, end: 5.10, vol: 0.004 },
            'IE00B1FZS798': { days: 120, start: 180.00, end: 175.50, vol: 0.007, basis: 'clean' },
            'LU0290358497': { days: 365, start: 139.50, end: 142.10, vol: 0.001 },
            'COMETA-CRESCITA': { days: 180, start: 26.00, end: 28.40, vol: 0.003 },
            'IT0005534141': { days: 150, start: 98.60, end: 99.80, vol: 0.002 },
        };
        // The year before the first purchase (what Update History fetches too):
        // the price climbs to `peak` × start, then slides to the purchase price.
        // It gives the demo buys near the high, on a dip and on a deep dip.
        const LEAD_DAYS = 365;
        const leadPeak: Record<string, number> = {
            'IE00B4L5Y983': 1.16,
            'IE00BKM4GZ66': 1.14,
            'IE00B3RBWM25': 1.06,
            'IE00BDBRDM35': 1.04,
            'IE00B1FZS798': 1.12,
            'LU0290358497': 1.0,
            'IT0005534141': 1.03,
        };
        const priceHistoryMap: PriceHistoryMap = {};
        for (const [ticker, cfg] of Object.entries(histConfig)) {
            const points: PricePoint[] = [];
            const peak = leadPeak[ticker];
            // No lead for the pension fund: it exercises the "not classified" buys.
            for (let d = cfg.days + LEAD_DAYS; peak !== undefined && d > cfg.days; d--) {
                const t = (cfg.days + LEAD_DAYS - d) / LEAD_DAYS; // 0..1 progress
                const from = cfg.start * 0.97, top = cfg.start * peak;
                const trend = t < 0.6 ? from + (top - from) * (t / 0.6) : top + (cfg.start - top) * ((t - 0.6) / 0.4);
                const date = new Date(today - d * ONE_DAY).toISOString().split('T')[0];
                points.push([date, Math.round(trend * 100) / 100]);
            }
            for (let d = cfg.days; d >= 0; d--) {
                const t = cfg.days === 0 ? 1 : (cfg.days - d) / cfg.days; // 0..1 progress
                const trend = cfg.start + (cfg.end - cfg.start) * t;
                // Deterministic wobble, damped to 0 on the final point so the
                // series lands exactly on the current price.
                const wobble = d === 0 ? 0 : Math.sin((cfg.days - d) * 1.7) * trend * cfg.vol;
                const price = Math.round((trend + wobble) * 100) / 100;
                const date = new Date(today - d * ONE_DAY).toISOString().split('T')[0];
                points.push([date, price]);
            }
            priceHistoryMap[ticker] = {
                points,
                granularity: 'D',
                priceBasis: cfg.basis ?? 'dirty',
                lastHistoryFetch: timestamp,
            };
        }

        // 5c. PAC plans (piani di accumulo) — three plans covering the whole
        // feature matrix: EUR budget with whole-unit rounding whose residue is
        // parked and carried over, fixed-quantity buys with a skipped
        // installment, and a paused plan. Past installments are materialized
        // exactly like confirmPacInstalment does (price read from the local
        // history, real Buy transaction, residue parked on the broker) so the
        // schedule, Undo, broker allocations and Performance all agree; the
        // most recent due date of each active plan is left pending so the
        // Confirm / Skip actions are visible.
        const todayIso = new Date(today).toISOString().split('T')[0];
        const mockPacPlans: PacPlan[] = [
            {
                // A plan that buys the whole portfolio, split by its quotas:
                // its first installment is due today (Operations shows what to buy).
                id: 'mock-pac-portfolio',
                name: 'Monthly Core contribution',
                target: 'portfolio',
                ticker: '',
                portfolioId: pIdMain,
                brokerId: 'b3',
                mode: 'amount',
                amount: 800,
                frequency: 'monthly',
                startDate: todayIso,
                costMode: 'broker',
                costsIncluded: true,
                rounding: 'fractional',
                active: true,
                createdAt: timestamp,
            },
            {
                id: 'mock-pac-swda',
                name: 'Monthly SWDA accumulation',
                ticker: 'IE00B4L5Y983',
                portfolioId: pIdMain,
                brokerId: 'b3',
                mode: 'amount',
                amount: 500,
                frequency: 'monthly',
                startDate: addPeriods(todayIso, 'monthly', -3),
                costMode: 'broker',
                costsIncluded: true,
                rounding: 'floor-carry',
                active: true,
                createdAt: timestamp,
            },
            {
                // Quantity mode on a ticker with a long-enough price history:
                // installments are priced from it, so the start date must stay
                // inside the series (EMIM carries 200 days of closes).
                id: 'mock-pac-emim',
                name: 'Quarterly EM top-up',
                ticker: 'IE00BKM4GZ66',
                portfolioId: pIdMain,
                brokerId: 'b1',
                mode: 'quantity',
                quantity: 20,
                frequency: 'quarterly',
                startDate: addPeriods(todayIso, 'quarterly', -2),
                costMode: 'broker',
                costsIncluded: true,
                rounding: 'fractional',
                active: true,
                createdAt: timestamp,
            },
            {
                id: 'mock-pac-xeon',
                name: 'Weekly overnight top-up',
                ticker: 'LU0290358497',
                portfolioId: pIdSafe,
                brokerId: 'b2',
                mode: 'amount',
                amount: 200,
                frequency: 'weekly',
                startDate: addPeriods(todayIso, 'weekly', -4),
                endDate: addPeriods(todayIso, 'weekly', 8),
                costMode: 'percent',
                costPercent: 0.19,
                costsIncluded: false,
                rounding: 'floor',
                active: false,
                createdAt: timestamp,
            },
        ];

        const mockPacExecutions: PacExecution[] = [];
        const registerPacInstalment = (plan: PacPlan, dueDate: string) => {
            if (plan.target === 'portfolio') return; // no history to settle: its one installment is still due
            const price = priceAtDetailed(priceHistoryMap[plan.ticker], dueDate)?.price;
            if (price === undefined) return;
            const broker = mockBrokers.find(b => b.id === plan.brokerId);
            const carryIn = carryInFor(plan, mockPacExecutions, dueDate);
            const math = computeInstalment({ plan, price, carryIn, broker });
            const transactionId = `mock-pac-tx-${mockPacExecutions.length + 1}`;
            txs.push({
                id: transactionId,
                portfolioId: plan.portfolioId,
                ticker: plan.ticker,
                date: dueDate,
                amount: math.quantity,
                price,
                direction: 'Buy',
                brokerId: plan.brokerId,
                freeCommission: math.fee === 0 ? true : undefined,
            });
            if (broker && math.parkedDelta) {
                const parked = Math.max(0, Math.round(((broker.liquidityAllocations?.[plan.portfolioId] ?? 0) + math.parkedDelta) * 100) / 100);
                broker.liquidityAllocations = { ...(broker.liquidityAllocations ?? {}), [plan.portfolioId]: parked };
            }
            mockPacExecutions.push({
                planId: plan.id, dueDate, transactionId, executedDate: dueDate,
                price, quantity: math.quantity, cost: math.fee,
                carryIn, carryOut: math.carryOut, parkedDelta: math.parkedDelta,
                priceSource: 'history',
                confirmedAt: new Date(`${dueDate}T12:00:00`).toISOString(),
            });
        };

        for (const plan of mockPacPlans) {
            const dueDates = generateInstalments(plan, todayIso);
            dueDates.forEach((dueDate, idx) => {
                const isLast = idx === dueDates.length - 1;
                // Active plans keep their latest installment pending (status
                // "due"); the paused one is fully settled.
                if (isLast && plan.active) return;
                // One skipped installment on the quarterly plan, to show that status.
                if (plan.id === 'mock-pac-emim' && idx === 1) {
                    mockPacExecutions.push({
                        planId: plan.id, dueDate, skipped: true,
                        confirmedAt: new Date(`${dueDate}T12:00:00`).toISOString(),
                    });
                    return;
                }
                registerPacInstalment(plan, dueDate);
            });
        }

        // 6. Macro & Goal Allocations (Global Targets)
        // Goal split: 60% Growth, 20% Security, 20% Protection.
        // Reflected in macro classes: 60% Stock (Growth), 40% Bond (Security + Protection).
        const newMacros: MacroAllocation = {
            'Stock': 60,
            'Bond': 40,
            'Cash': 0,
            'Crypto': 0,
            'Commodity': 0
        };

        const newGoals: GoalAllocation = {
            'Growth': 60,
            'Security': 20,
            'Protection': 20,
            'Liquidity': 0
        };

        // 7. Apply All
        setTransactions(txs);
        setAssetSettings(newSettings);
        setPortfolios(portfoliosList);
        setGoals(mockGoals);
        setMarketData(mockPrices);
        setPriceHistory(priceHistoryMap);
        setPacPlans(mockPacPlans);
        setPacExecutions(mockPacExecutions);
        setMacroAllocations(newMacros);
        setGoalAllocations(newGoals);
        // Percentages throughout, summing to 100 with the liquidity target, so
        // the demo stays fully allocated whatever the prices do — a fixed euro
        // amount could only promise that on the day it was written. The old
        // "remainder" ratio group used to absorb the difference; with ratio
        // groups gone, the targets have to add up on their own.
        setStoredAssetAllocationSettings({
            liquidityTarget: { mode: 'percent', value: 10 },
            portfolioTargets: {
                // Main Strategy, its Tactical Tilt and the Bond Allocation are
                // one parent/child group, so they take ONE target, keyed on the
                // group. How that target is shared between them is the ratio on
                // the portfolios (75/20/5), not three rows in this table.
                [`${MERGED_PORTFOLIO_PREFIX}${pIdMain}`]: { mode: 'percent', value: 75 },
                [pIdSafe]: { mode: 'percent', value: 15 },
                // Goal Ladder answers to its dated goals, not to a share of the
                // wealth: it counts in the total but is never moved from here.
                [pIdLadder]: { mode: 'locked', value: 0 },
                [pIdPension]: { mode: 'locked', value: 0 }
            }
        });
        // 7a-bis. Household members: personal brokers are split between two
        // people so the per-person scope chips have something to filter.
        setPeople([
            { id: 'person-a', name: 'Marco', order: 0 },
            { id: 'person-b', name: 'Giulia', order: 1 }
        ]);
        setBrokers(mockBrokers);

        // 7b. Virtual bond: a Safety Net ladder rung awaiting a real BTP.
        // Part of its target is already parked as cash on the placeholder
        // (see the _VBOND_ Buy above); the bond-proposal engine will suggest
        // real ISINs when the maturity window opens.
        setVirtualBonds([
            {
                id: 'mock-vb-1',
                label: 'BTP ladder ~2032',
                targetMaturityDate: '2032-06-01',
                universe: 'IT',
                minMonthsBefore: 6,
                maxMonthsBefore: 18,
                createdAt: timestamp
            },
            // Goal Ladder rung covering two YNAB goals (wedding + sabbatical).
            {
                id: 'mock-vb-2',
                label: 'BTP ~2029 (Wedding)',
                targetMaturityDate: '2029-06-01',
                universe: 'IT',
                minMonthsBefore: 1,
                maxMonthsBefore: 12,
                createdAt: timestamp
            }
        ]);

        // 7c. Free-buy promotions: Trade Republic waives BUY commissions on
        // these ISINs in the given months. Drives the FREE badge + auto
        // free-commission toggle in the trade-cost popover and the
        // "Missing Free flag?" warning in the transaction list.
        const monthKeyAt = (offsetDays: number) => new Date(today - offsetDays * ONE_DAY).toISOString().slice(0, 7);
        const promoPeriods: FreeCommissionPeriod[] = [
            { monthKey: monthKeyAt(0), brokerId: 'b3', isins: ['IE00B4L5Y983', 'IE00B3RBWM25'] }
        ];
        if (monthKeyAt(15) !== monthKeyAt(0)) {
            // Keep the 15-day-old free-commission Buy consistent when it falls
            // in the previous month.
            promoPeriods.push({ monthKey: monthKeyAt(15), brokerId: 'b3', isins: ['IE00B4L5Y983'] });
        }
        setFreeCommissionPeriods(promoPeriods);

        // 8. YNAB integration mock data
        setYnabConfig({
            apiKey: 'mock-ynab-key',
            budgetId: 'mock-budget-id',
            budgetName: 'Family Budget',
            currencyIso: 'EUR',
            // Two budgets, so broker mappings can be spread across them.
            budgets: [
                { id: 'mock-budget-id', name: 'Family Budget', currencyIso: 'EUR' },
                { id: 'mock-budget-personal', name: 'Personal Budget', currencyIso: 'EUR' },
            ],
            avgMonthsWindow: 6,
            lastSyncAt: timestamp,
            goalsGroupId: 'ynab-grp-goals',
            goalsGroupName: 'Investment Goals',
            lastGoalsSyncAt: timestamp
        });
        setYnabCategories([
            // ── Investments ──────────────────────────────────────────────────
            { id: 'ynab-cat-1', groupId: 'ynab-grp-inv', groupName: 'Investments', name: 'ETF DCA (SWDA)', balanceMilliunits: 1200000, budgetedMilliunits: 500000, avgBudgetedMilliunits: 480000, avgMonthsCount: 6 },
            { id: 'ynab-cat-2', groupId: 'ynab-grp-inv', groupName: 'Investments', name: 'Bonds ETF (AGGH)', balanceMilliunits: 400000, budgetedMilliunits: 150000, avgBudgetedMilliunits: 160000, avgMonthsCount: 6 },
            { id: 'ynab-cat-3', groupId: 'ynab-grp-inv', groupName: 'Investments', name: 'Pension Fund (COMETA)', balanceMilliunits: 600000, budgetedMilliunits: 200000, avgBudgetedMilliunits: 195000, avgMonthsCount: 6 },
            { id: 'ynab-cat-4', groupId: 'ynab-grp-inv', groupName: 'Investments', name: 'Crypto (unmapped)', balanceMilliunits: 300000, budgetedMilliunits: 100000, avgBudgetedMilliunits: 120000, avgMonthsCount: 6 },
            // ── Savings ──────────────────────────────────────────────────────
            { id: 'ynab-cat-5', groupId: 'ynab-grp-sav', groupName: 'Savings', name: 'Emergency Fund', balanceMilliunits: 5000000, budgetedMilliunits: 200000, avgBudgetedMilliunits: 250000, avgMonthsCount: 6 },
            { id: 'ynab-cat-6', groupId: 'ynab-grp-sav', groupName: 'Savings', name: 'Travel Fund', balanceMilliunits: 800000, budgetedMilliunits: 150000, avgBudgetedMilliunits: 140000, avgMonthsCount: 6 },
            { id: 'ynab-cat-7', groupId: 'ynab-grp-sav', groupName: 'Savings', name: 'Home Renovations', balanceMilliunits: 1500000, budgetedMilliunits: 300000, avgBudgetedMilliunits: 280000, avgMonthsCount: 6 },
            // ── Monthly Expenses ──────────────────────────────────────────────
            { id: 'ynab-cat-8', groupId: 'ynab-grp-exp', groupName: 'Monthly Expenses', name: 'Groceries', balanceMilliunits: 350000, budgetedMilliunits: 400000, avgBudgetedMilliunits: 380000, avgMonthsCount: 6 },
            { id: 'ynab-cat-9', groupId: 'ynab-grp-exp', groupName: 'Monthly Expenses', name: 'Restaurants & Takeaway', balanceMilliunits: 120000, budgetedMilliunits: 200000, avgBudgetedMilliunits: 175000, avgMonthsCount: 6 },
            { id: 'ynab-cat-10', groupId: 'ynab-grp-exp', groupName: 'Monthly Expenses', name: 'Transport', balanceMilliunits: 80000, budgetedMilliunits: 120000, avgBudgetedMilliunits: 110000, avgMonthsCount: 6 },
            { id: 'ynab-cat-11', groupId: 'ynab-grp-exp', groupName: 'Monthly Expenses', name: 'Health & Pharmacy', balanceMilliunits: -50000, budgetedMilliunits: 100000, avgBudgetedMilliunits: 90000, avgMonthsCount: 6 },
            // ── Housing ──────────────────────────────────────────────────────
            { id: 'ynab-cat-12', groupId: 'ynab-grp-hous', groupName: 'Housing', name: 'Mortgage / Rent', balanceMilliunits: 0, budgetedMilliunits: 900000, avgBudgetedMilliunits: 900000, avgMonthsCount: 6 },
            { id: 'ynab-cat-13', groupId: 'ynab-grp-hous', groupName: 'Housing', name: 'Utilities (gas, electric, water)', balanceMilliunits: 60000, budgetedMilliunits: 150000, avgBudgetedMilliunits: 140000, avgMonthsCount: 6 },
            { id: 'ynab-cat-14', groupId: 'ynab-grp-hous', groupName: 'Housing', name: 'Internet & Phone', balanceMilliunits: 20000, budgetedMilliunits: 50000, avgBudgetedMilliunits: 50000, avgMonthsCount: 6 },
        ]);
        // Each investment category names the asset its money becomes, plus the
        // broker and portfolio the order belongs to — which is what the funding
        // plan needs to price the commission and book the trade. Between them
        // they cover every case the plan handles: a free-buy promo (SWDA at
        // Trade Republic), a flat fee (Degiro), a percent plan with a minimum
        // (Directa), a bond that trades in €1,000 lots (the BTP), a category that
        // funds a whole portfolio and lets its weights choose, and money that
        // simply stays liquid at a broker.
        // Wires leave the current account unless a category says otherwise.
        setYnabFundingSettings({ ...DEFAULT_YNAB_FUNDING_SETTINGS, defaultSourceBrokerId: 'b6' });
        setYnabMappings([
            { categoryId: 'ynab-cat-1', target: { kind: 'asset', ticker: 'IE00B4L5Y983', brokerId: 'b3', portfolioId: pIdMain } },
            // Funded by the joint account instead of the default one, so the wire
            // to Degiro leaves from two accounts at once.
            { categoryId: 'ynab-cat-2', target: { kind: 'asset', ticker: 'IE00BDBRDM35', brokerId: 'b1', portfolioId: pIdBonds }, sourceBrokerId: 'b4' },
            { categoryId: 'ynab-cat-3', target: { kind: 'asset', ticker: 'LU0290358497', brokerId: 'b2', portfolioId: pIdSafe } },
            // A whole portfolio as the destination: the Tactical Tilt's own
            // weights decide which of its rows this money buys.
            { categoryId: 'ynab-cat-6', target: { kind: 'portfolio', portfolioId: pIdMainTilt, brokerId: 'b1' } },
            // The emergency fund: kept at Degiro as cash and counted by the
            // coverage panel against six months of fixed spending.
            { categoryId: 'ynab-cat-5', target: { kind: 'cash', brokerId: 'b1' }, emergencyFund: true },
            { categoryId: 'ynab-cat-7', target: { kind: 'asset', ticker: 'IT0005534141', brokerId: 'b2', portfolioId: pIdLadder } },
            // cat-4 (Crypto) and housing/expenses are not invested; the day-to-day
            // ones live on the joint account, which the coverage panel checks.
            { categoryId: 'ynab-cat-12', target: { kind: 'unmapped' }, sourceBrokerId: 'b4' },
            { categoryId: 'ynab-cat-13', target: { kind: 'unmapped' }, sourceBrokerId: 'b4' },
            { categoryId: 'ynab-cat-8', target: { kind: 'unmapped' }, sourceBrokerId: 'b4' },
        ]);

        // 8b. YNAB Goals — synced from the "Investment Goals" category group.
        // Each goal carries the YNAB target/coverage and is funded by one or
        // more portfolios via goal allocations (drives the YNAB Goals page).
        setYnabGoals([
            { id: 'yg-house', ynabBudgetId: 'mock-budget-id', name: 'House Down Payment', targetAmount: 60000, targetDate: '2027-12-01', cashCoverage: 15000, ynabMonthlyFunding: 800, ynabActivityThisMonth: 800, goalType: 'TB', targetSource: 'parsed-name', lastSyncedAt: timestamp },
            { id: 'yg-car', ynabBudgetId: 'mock-budget-id', name: 'New Car', targetAmount: 25000, targetDate: addPeriods(todayIso, 'monthly', 20), cashCoverage: 9000, ynabMonthlyFunding: 400, ynabActivityThisMonth: 400, goalType: 'TBD', targetSource: 'parsed-note', lastSyncedAt: timestamp },
            { id: 'yg-sabbatical', ynabBudgetId: 'mock-budget-id', name: 'Sabbatical Year', targetAmount: 40000, cashCoverage: 5000, ynabMonthlyFunding: 300, targetSource: 'manual-override', lastSyncedAt: timestamp },
            // Target taken from YNAB's own goal fields (no "15000€ by 2029-06" in
            // the category name or note) — the case the forecast used to miss.
            { id: 'yg-wedding', ynabBudgetId: 'mock-budget-id', name: 'Wedding', targetAmount: 15000, targetDate: '2029-06-30', cashCoverage: 3000, ynabMonthlyFunding: 250, ynabActivityThisMonth: 250, goalType: 'TBD', targetSource: 'ynab-goal', lastSyncedAt: timestamp },
            // Created in the tool: no YNAB category behind it.
            makeToolGoal({ id: 'wg-cabin', name: 'Lake Cabin', amount: 45000, targetDate: `${new Date().getFullYear() + 13}-06-01` }, timestamp),
        ]);
        setYnabGoalAllocations([
            { id: 'yga-1', portfolioId: pIdSafe, ynabGoalId: 'yg-house', amount: 12000, createdAt: timestamp, updatedAt: timestamp },
            { id: 'yga-2', portfolioId: pIdBonds, ynabGoalId: 'yg-house', amount: 2000, createdAt: timestamp, updatedAt: timestamp },
            { id: 'yga-3', portfolioId: pIdSafe, ynabGoalId: 'yg-car', amount: 6000, createdAt: timestamp, updatedAt: timestamp },
            // Pinned to a row of the goal-matching portfolio: these are the €
            // targets of those rows, not value set aside today.
            { id: 'yga-4', portfolioId: pIdLadder, ynabGoalId: 'yg-house', amount: 6000, ticker: 'IT0005534141', createdAt: timestamp, updatedAt: timestamp },
            { id: 'yga-5', portfolioId: pIdLadder, ynabGoalId: 'yg-wedding', amount: 8000, ticker: getVirtualBondTicker('mock-vb-2'), createdAt: timestamp, updatedAt: timestamp },
            { id: 'yga-6', portfolioId: pIdLadder, ynabGoalId: 'yg-sabbatical', amount: 4000, ticker: getVirtualBondTicker('mock-vb-2'), createdAt: timestamp, updatedAt: timestamp },
        ]);

        // 8c. Rolling-year spending history + macro-class mappings — drives the
        // Summary Analysis view. Values are deterministic (seasonal utilities,
        // a vacation spike in August) so screenshots are reproducible.
        const mmu = (eur: number) => Math.round(eur * 1000);
        const winterBoost = [60, 50, 30, 10, 0, 0, 0, 0, 10, 20, 40, 55]; // Jan..Dec
        const spendingHistory: YnabMonthSnapshot[] = [];
        for (let i = 12; i >= 1; i--) {
            const d = new Date(Date.UTC(new Date(today).getUTCFullYear(), new Date(today).getUTCMonth() - i, 1));
            const monthIdx = d.getUTCMonth();
            const month = `${d.getUTCFullYear()}-${String(monthIdx + 1).padStart(2, '0')}-01`;
            const isAugust = monthIdx === 7;
            const categories = [
                // Housing → structural
                { categoryId: 'ynab-cat-12', name: 'Mortgage / Rent', groupId: 'ynab-grp-hous', groupName: 'Housing', budgetedMilliunits: mmu(900), activityMilliunits: -mmu(900) },
                { categoryId: 'ynab-cat-13', name: 'Utilities (gas, electric, water)', groupId: 'ynab-grp-hous', groupName: 'Housing', budgetedMilliunits: mmu(150), activityMilliunits: -mmu(110 + winterBoost[monthIdx]) },
                { categoryId: 'ynab-cat-14', name: 'Internet & Phone', groupId: 'ynab-grp-hous', groupName: 'Housing', budgetedMilliunits: mmu(50), activityMilliunits: -mmu(50) },
                // Monthly Expenses → variable (Restaurants overridden to compressible)
                { categoryId: 'ynab-cat-8', name: 'Groceries', groupId: 'ynab-grp-exp', groupName: 'Monthly Expenses', budgetedMilliunits: mmu(400), activityMilliunits: -mmu(360 + (i * 13) % 50) },
                { categoryId: 'ynab-cat-9', name: 'Restaurants & Takeaway', groupId: 'ynab-grp-exp', groupName: 'Monthly Expenses', budgetedMilliunits: mmu(200), activityMilliunits: -mmu(150 + (i * 17) % 70) },
                { categoryId: 'ynab-cat-10', name: 'Transport', groupId: 'ynab-grp-exp', groupName: 'Monthly Expenses', budgetedMilliunits: mmu(120), activityMilliunits: -mmu(100 + (i * 7) % 30) },
                { categoryId: 'ynab-cat-11', name: 'Health & Pharmacy', groupId: 'ynab-grp-exp', groupName: 'Monthly Expenses', budgetedMilliunits: mmu(100), activityMilliunits: -mmu(40 + (i * 23) % 80) },
                // Lifestyle — intentionally left unmapped to show the warning
                { categoryId: 'ynab-cat-15', name: 'Streaming & Subscriptions', groupId: 'ynab-grp-life', groupName: 'Lifestyle', budgetedMilliunits: mmu(35), activityMilliunits: -mmu(35) },
                // Investments
                { categoryId: 'ynab-cat-1', name: 'ETF DCA (SWDA)', groupId: 'ynab-grp-inv', groupName: 'Investments', budgetedMilliunits: mmu(500), activityMilliunits: -mmu(500) },
                { categoryId: 'ynab-cat-2', name: 'Bonds ETF (AGGH)', groupId: 'ynab-grp-inv', groupName: 'Investments', budgetedMilliunits: mmu(150), activityMilliunits: -mmu(150) },
                { categoryId: 'ynab-cat-3', name: 'Pension Fund (COMETA)', groupId: 'ynab-grp-inv', groupName: 'Investments', budgetedMilliunits: mmu(200), activityMilliunits: -mmu(200) },
                // Savings → sinking funds (Travel is spent during the August vacation)
                { categoryId: 'ynab-cat-5', name: 'Emergency Fund', groupId: 'ynab-grp-sav', groupName: 'Savings', budgetedMilliunits: mmu(200), activityMilliunits: 0 },
                { categoryId: 'ynab-cat-6', name: 'Travel Fund', groupId: 'ynab-grp-sav', groupName: 'Savings', budgetedMilliunits: mmu(150), activityMilliunits: isAugust ? -mmu(1400) : 0 },
                // One-off renovation paid mostly from the balance saved in
                // previous years (7,500 spent vs 3,600 assigned in-window) —
                // drives the "From past savings" metric in Summary Analysis.
                { categoryId: 'ynab-cat-7', name: 'Home Renovations', groupId: 'ynab-grp-sav', groupName: 'Savings', budgetedMilliunits: mmu(300), activityMilliunits: i === 5 ? -mmu(7500) : 0 },
            ];
            spendingHistory.push({
                month,
                incomeMilliunits: mmu(4300 + (i * 31) % 300),
                budgetedMilliunits: categories.reduce((s, c) => s + c.budgetedMilliunits, 0),
                activityMilliunits: categories.reduce((s, c) => s + c.activityMilliunits, 0),
                categories,
                syncedAt: timestamp,
            });
        }
        // The second budget carries a smaller history of its own and is attributed
        // to Giulia, so the Forecast source chips have both a family and a personal
        // stream of income/expenses to add up or leave out.
        const personalHistory: YnabMonthSnapshot[] = spendingHistory.map(snap => {
            const categories = [
                { categoryId: 'ynab-p-rent', name: 'Room & Bills', groupId: 'ynab-grp-hous', groupName: 'Housing', budgetedMilliunits: mmu(400), activityMilliunits: -mmu(400) },
                { categoryId: 'ynab-p-food', name: 'Groceries', groupId: 'ynab-grp-exp', groupName: 'Monthly Expenses', budgetedMilliunits: mmu(180), activityMilliunits: -mmu(170) },
                { categoryId: 'ynab-cat-9', name: 'Restaurants & Takeaway', groupId: 'ynab-grp-exp', groupName: 'Monthly Expenses', budgetedMilliunits: mmu(120), activityMilliunits: -mmu(110) },
            ];
            return {
                month: snap.month,
                incomeMilliunits: mmu(1800),
                budgetedMilliunits: categories.reduce((s, c) => s + c.budgetedMilliunits, 0),
                activityMilliunits: categories.reduce((s, c) => s + c.activityMilliunits, 0),
                categories,
                syncedAt: timestamp,
            };
        });
        setStoredYnabSpendingHistory({ 'mock-budget-id': spendingHistory, 'mock-budget-personal': personalHistory });
        setYnabBudgetOwners({ 'mock-budget-personal': 'person-b' });
        setYnabMacroMappings({
            groups: {
                'ynab-grp-hous': 'structural',
                'ynab-grp-exp': 'variable',
                'ynab-grp-inv': 'investments',
                'ynab-grp-sav': 'sinking',
                // 'ynab-grp-life' left unmapped on purpose
            },
            categories: {
                'ynab-cat-9': 'compressible', // Restaurants & Takeaway overrides its group
            },
            // When each outflow was decided ('ynab-grp-life' left out here too).
            decisionGroups: {
                'ynab-grp-hous': 'past',
                'ynab-grp-exp': 'current',
                'ynab-grp-inv': 'future',
                'ynab-grp-sav': 'future',
            },
        });

        // 8d. Broker ↔ YNAB account mappings: spread over both budgets, so the
        // liquidity sync and the budget grouping have something to show.
        setYnabAccountMappings({
            b1: { budgetId: 'mock-budget-id', accountId: 'mock-acc-degiro' },
            b2: { budgetId: 'mock-budget-id', accountId: 'mock-acc-directa' },
            b6: { budgetId: 'mock-budget-id', accountId: 'mock-acc-checking' },
            b3: { budgetId: 'mock-budget-personal', accountId: 'mock-acc-tr' },
        });

        // 8e. YNAB Off-budget map: Degiro and Directa are split by purpose,
        // with a few destinations already linked and the write guard set on the
        // primary budget. Nothing has been written to YNAB: the log and the
        // frozen goal shares start empty (a mock write would point at YNAB
        // transactions that do not exist, and rolling it back would fail).
        setYnabTrackingConfig({
            brokerSources: { b1: 'mock-acc-degiro', b2: 'mock-acc-directa' },
            destinationAccounts: {
                'goal:yg-house': 'mock-acc-goal-house',
                'goal:yg-car': 'mock-acc-goal-car',
                [`portfolio:${pIdMain}`]: 'mock-acc-growth',
            },
            guardBudgetId: 'mock-budget-id',
            guardAccountIds: ['mock-acc-degiro', 'mock-acc-directa', 'mock-acc-goal-house', 'mock-acc-goal-car', 'mock-acc-growth'],
        });
        setYnabWriteLog([]);
        setYnabGoalQuotes([]);
        setOperations([]);

        // 8f. Forecast planned expenses: re-seeded from the mock YNAB goals.
        setStoredPlannedForecastExpenses(null);

        // 8g. Fund Relocation: a goal split (cash level included) that asks to
        // move part of the oversized Safety Net into Growth and Security, with
        // Bond Allocation frozen — Growth still has its other portfolios to land in.
        setGoalModeTargets({ [LIQUIDITY_LEVEL_ID]: 10, 'goal-growth': 40, 'goal-protection': 42, 'goal-security': 8 });
        setGoalFlowPortfolioStates({ [pIdBonds]: 'frozen', [pIdPension]: 'frozen' });

        // Pyramid roles, for the Security Buffer and the investment plan.
        setSecurityBufferSettings({
            ...DEFAULT_SECURITY_BUFFER_SETTINGS, birthYear: new Date().getFullYear() - 40, riskFreePct: 2, riskFreeDate: timestamp.slice(0, 10),
            roles: { [pIdMain]: 'growth', [pIdSafe]: 'emergency', [pIdLadder]: 'goal', [pIdPension]: 'excluded' },
        });

        // Goal Pyramid: portfolios place their holdings by role; the free cash
        // and the portfolios with no role stay in the tray, to place by hand.
        setStoredWealthPlan({
            ...DEFAULT_WEALTH_PLAN_SETTINGS,
            goalMeta: {
                'yg-house': { priority: 'essential', why: 'A place of our own' },
                'yg-wedding': { priority: 'essential', flexYears: 1 },
                'yg-sabbatical': { priority: 'enhancement', why: 'Time to study' },
                'wg-cabin': { priority: 'enhancement', flexYears: 2, why: 'Summers outdoors' },
            },
        });

        // 8h. Asset scope: start from everything included.
        setAssetScope({ includeFamily: true, includeIlliquid: true, excludedPersonIds: [] });

        // 9. Aggregate UI: exclude VWRL from the aggregate view
        setAggregateExcludedTickers(['IE00B3RBWM25']);

        // Clear old legacy
        setOldTargets([]);
    };

    // Restores a backup (JSON file or decrypted Azure payload). The core fields
    // always replace the local ones; any other field the backup does not carry
    // (an older file or blob, written before the field existed) keeps its local
    // value rather than being wiped — so restoring an old backup never erases
    // YNAB mappings, virtual bonds or planner settings it never knew about.
    const importData = async (data: any): Promise<boolean> => {
        try {
            const parsed = parseBackupData(data, ynabConfig?.budgetId);

            // Write the storage first to guarantee persistence regardless of
            // React effect scheduling or migration effects ordering — encrypted
            // when local encryption is on, exactly as useLocalStorage would.
            const persist = (key: string, value: unknown) => {
                const json = JSON.stringify(value);
                if (security?.sleEnabled && !security.isLocked) security.writeEncryptedKey(key, json);
                else localStorage.setItem(key, json);
            };
            // One setter per restored field: the mapped type makes a field
            // added to the backup without a setter here a compile error.
            const setters: { [K in StoredBackupField]-?: (v: Exclude<ParsedBackup[K], undefined>) => void } = {
                transactions: setTransactions,
                assetSettings: setAssetSettings,
                portfolios: setPortfolios,
                brokers: setBrokers,
                marketData: setMarketData,
                assetAllocationSettings: setStoredAssetAllocationSettings,
                macroAllocations: setMacroAllocations,
                goalAllocations: setGoalAllocations,
                goals: setGoals,
                aggregateExcludedTickers: setAggregateExcludedTickers,
                goalModeTargets: setGoalModeTargets,
                goalFlowPortfolioStates: setGoalFlowPortfolioStates,
                ynabMappings: setYnabMappings,
                ynabFundingSettings: setYnabFundingSettings,
                ynabAccountMappings: setYnabAccountMappings,
                ynabGoals: setYnabGoals,
                ynabGoalAllocations: setYnabGoalAllocations,
                ynabMacroMappings: setYnabMacroMappings,
                ynabBudgetOwners: setYnabBudgetOwners,
                ynabTrackingConfig: setYnabTrackingConfig,
                ynabWriteLog: setYnabWriteLog,
                ynabGoalQuotes: setYnabGoalQuotes,
                operations: setOperations,
                virtualBonds: setVirtualBonds,
                freeCommissionPeriods: setFreeCommissionPeriods,
                plannedForecastExpenses: setStoredPlannedForecastExpenses,
                assetScope: setAssetScope,
                homeChartMode: setHomeChartMode,
                people: setPeople,
                pacPlans: setPacPlans,
                pacExecutions: setPacExecutions,
                securityBufferSettings: setSecurityBufferSettings,
                wealthPlanSettings: setStoredWealthPlan,
            };
            for (const [field, key, value] of backupStorageEntries(parsed)) {
                persist(key, value);
                (setters[field] as (v: unknown) => void)(value);
            }
            localStorage.removeItem('portfolio_global_rebalancing_v1');
            persist('portfolio_targets_v2', []);
            setOldTargets([]);
            const { ynabGoalsGroupId, ynabGoalsGroupName, ynabLastGoalsSyncAt } = parsed;
            if (ynabGoalsGroupId !== undefined || ynabGoalsGroupName !== undefined || ynabLastGoalsSyncAt !== undefined) {
                setYnabConfigState(prev => prev ? {
                    ...prev,
                    goalsGroupId: ynabGoalsGroupId ?? prev.goalsGroupId,
                    goalsGroupName: ynabGoalsGroupName ?? prev.goalsGroupName,
                    lastGoalsSyncAt: ynabLastGoalsSyncAt ?? prev.lastGoalsSyncAt,
                } : prev);
            }

            return true;
        } catch (e) {
            console.error('Failed to import data', e);
            return false;
        }
    };

    const syncToAzure = async (): Promise<{ ok: boolean; error?: string }> => {
        const config = azureConfigRef.current;
        if (!config.enabled || !config.sasUrl || !config.passphrase)
            return { ok: false, error: 'Azure non configurato o disabilitato' };
        try {
            setAzureSyncing(true);
            // NOTE: priceHistory is intentionally NOT in the payload — it can grow
            // to megabytes and would be re-uploaded on every debounced sync. It is
            // local-only, with its own export/import JSON in Settings.
            const done = await syncIfNotNewer(currentBackupData(), { evenIfSame: true });
            if (done !== 'uploaded') return { ok: false, error: done === 'restored' ? 'Nothing uploaded: the newer copy on Azure has been restored here.' : 'Nothing uploaded: the copy on Azure is more recent.' };
            return { ok: true };
        } catch (e) {
            const error = e instanceof Error ? e : new Error(String(e));
            const errorLog = {
                timestamp: new Date().toISOString(),
                action: 'syncToAzure',
                message: error.message,
                stack: error.stack,
            };
            console.error('[Azure Sync] Failed:', errorLog);
            return { ok: false, error: String(e) };
        } finally {
            setAzureSyncing(false);
        }
    };

    const restoreFromAzure = async (): Promise<{ ok: boolean; error?: string }> => {
        const config = azureConfigRef.current;
        if (!config.sasUrl || !config.passphrase) return { ok: false, error: 'Azure not configured' };
        try {
            setAzureSyncing(true);
            const copy = await downloadFromAzure(config.sasUrl);
            if (!copy) return { ok: false, error: 'No data found on Azure' };
            const { buffer } = copy;
            const decrypted = await decrypt(buffer, config.passphrase);
            const payload: SyncPayload = JSON.parse(decrypted);
            lastRestoreRef.current = Date.now();
            if (!await importData(payload)) return { ok: false, error: 'The Azure copy is not a valid backup: nothing was changed.' };
            noteAzureCopy({ lastSync: payload.syncTimestamp, knownCopy: copy.modified ?? undefined, syncedHash: undefined });
            console.log(`[Azure Restore] Success: restored ${buffer.byteLength} bytes at ${new Date().toISOString()}`);
            return { ok: true };
        } catch (e) {
            const error = e instanceof Error ? e : new Error(String(e));
            const errorLog = {
                timestamp: new Date().toISOString(),
                action: 'restoreFromAzure',
                message: error.message,
                stack: error.stack,
            };
            console.error('[Azure Restore] Failed:', errorLog);
            return { ok: false, error: String(e) };
        } finally {
            setAzureSyncing(false);
        }
    };

    // YNAB methods
    const setYnabConfig = (config: YnabConfig | null) => {
        setYnabConfigState(config);
        if (config === null) {
            setYnabCategories([]);
        }
    };

    const handleYnabListBudgets = async (apiKey: string) => {
        const result = await ynabListBudgets(apiKey);
        if (result.success && result.data) return { ok: true, budgets: result.data };
        return { ok: false, error: result.error };
    };

    const syncYnabBudget = async (): Promise<{ ok: boolean; error?: string }> => {
        if (!ynabConfig?.apiKey || !ynabConfig?.budgetId) {
            return { ok: false, error: 'YNAB non configurato.' };
        }
        try {
            setYnabSyncing(true);
            const [result, avgResult] = await Promise.all([
                ynabGetCategories(ynabConfig.apiKey, ynabConfig.budgetId),
                ynabGetAverages(ynabConfig.apiKey, ynabConfig.budgetId, ynabConfig.avgMonthsWindow ?? 6),
            ]);
            if (!result.success || !result.data) {
                return { ok: false, error: result.error || 'Error during synchronization.' };
            }
            const averages = avgResult.success && avgResult.data ? avgResult.data : null;
            if (!avgResult.success) {
                console.warn('[YNAB] Failed to fetch historical averages:', avgResult.error);
            }
            const merged = result.data.map(c => {
                const avg = averages?.get(c.id);
                return avg
                    ? {
                        ...c,
                        avgBudgetedMilliunits: avg.avgBudgetedMilliunits,
                        avgMonthsCount: avg.monthsCount,
                        avgSpentMilliunits: avg.avgSpentMilliunits,
                        spentMonthsCount: avg.spentMonthsCount,
                    }
                    : c;
            });
            setYnabCategories(merged);
            // A goal's cash is its category's Available: keep it current on every
            // sync, not only when the goals group is re-synced.
            const balanceById = new Map(merged.map(c => [c.id, milliunitsToEur(c.balanceMilliunits)]));
            setYnabGoals(prev => prev.map(g => {
                const balance = balanceById.get(g.id);
                return balance === undefined || balance === g.cashCoverage ? g : { ...g, cashCoverage: balance };
            }));
            setYnabConfigState(prev => prev ? { ...prev, lastSyncAt: new Date().toISOString() } : prev);
            return { ok: true };
        } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
        } finally {
            setYnabSyncing(false);
        }
    };

    const setYnabMapping = (categoryId: string, target: YnabMappingTarget) => {
        setYnabMappings(prev => {
            const idx = prev.findIndex(m => m.categoryId === categoryId);
            if (target.kind === 'unmapped') {
                if (idx === -1) return prev;
                // The row also says where the money sits and whether it is part
                // of the emergency fund; only an empty row is dropped.
                const { sourceBrokerId, emergencyFund } = prev[idx];
                if (!sourceBrokerId && !emergencyFund) return prev.filter(m => m.categoryId !== categoryId);
                const copy = prev.slice();
                copy[idx] = { ...prev[idx], target };
                return copy;
            }
            // Re-pointing a category keeps the account its money comes from:
            // where it goes and where it starts are independent choices.
            const next = { ...prev[idx], categoryId, target };
            if (idx === -1) return [...prev, next];
            const copy = prev.slice();
            copy[idx] = next;
            return copy;
        });
    };

    // Upserts: where a category's money sits is worth saying even when it is
    // not being invested anywhere.
    const patchYnabMapping = (categoryId: string, patch: Partial<YnabCategoryMapping>) => {
        setYnabMappings(prev => {
            const idx = prev.findIndex(m => m.categoryId === categoryId);
            const base: YnabCategoryMapping = idx === -1
                ? { categoryId, target: { kind: 'unmapped' } }
                : prev[idx];
            const next: YnabCategoryMapping = { ...base, ...patch };
            (Object.keys(patch) as (keyof YnabCategoryMapping)[]).forEach(k => {
                if (next[k] === undefined) delete next[k];
            });
            const empty = next.target.kind === 'unmapped' && !next.sourceBrokerId && !next.emergencyFund;
            if (idx === -1) return empty ? prev : [...prev, next];
            if (empty) return prev.filter(m => m.categoryId !== categoryId);
            const copy = prev.slice();
            copy[idx] = next;
            return copy;
        });
    };

    const setYnabMappingSource = (categoryId: string, brokerId: string | null) =>
        patchYnabMapping(categoryId, { sourceBrokerId: brokerId || undefined });

    const setYnabMappingEmergency = (categoryId: string, emergencyFund: boolean) =>
        patchYnabMapping(categoryId, { emergencyFund: emergencyFund || undefined });

    // A goal read off the category itself: the "Name - 2500€ - 2030" descriptor
    // in its name or note, else YNAB's own goal target.
    const goalFromCategory = (category: YnabCategory): YnabGoal => {
        const parsed = parseGoalDescriptor(category.name, category.note);
        const native = nativeGoalTarget(category);
        const amount = parsed.amount ?? native.amount;
        const date = parsed.date ?? native.date;
        return {
            id: category.id,
            ynabBudgetId: ynabConfig?.budgetId ?? '',
            name: parsed.name ?? category.name,
            ...(amount !== null ? { targetAmount: amount } : {}),
            ...(date !== null ? { targetDate: date } : {}),
            cashCoverage: milliunitsToEur(category.balanceMilliunits),
            goalType: category.goalType,
            targetSource: parsed.source ?? (native.amount !== null || native.date !== null ? 'ynab-goal' : 'manual-override'),
            lastSyncedAt: new Date().toISOString(),
            origin: 'category',
        };
    };

    const ensureCategoryGoal = (categoryId: string): YnabGoal | null => {
        const existing = ynabGoals.find(g => g.id === categoryId);
        if (existing) {
            if (existing.archived) setYnabGoals(prev => prev.map(g => g.id === categoryId ? reopenGoal(g) : g));
            return existing.archived ? reopenGoal(existing) : existing;
        }
        const category = ynabCategories.find(c => c.id === categoryId);
        if (!category) return null;
        const goal = goalFromCategory(category);
        setYnabGoals(prev => prev.some(g => g.id === categoryId) ? prev : [...prev, goal]);
        return goal;
    };

    // Every change to a goal's name, amount or date goes through here, so the
    // Forecast's planned expenses follow it. While they were never seeded
    // (null) the auto-seed above takes care of them.
    const changeGoals = (update: (prev: YnabGoal[]) => YnabGoal[]) => {
        setYnabGoals(update);
        setStoredPlannedForecastExpenses(prev => prev && followGoalsInForecast(prev, ynabGoals, update(ynabGoals), ynabGoalAllocations, portfolios));
    };

    const saveToolGoal: PortfolioContextType['saveToolGoal'] = input => {
        const id = input.id ?? `tg-${crypto.randomUUID()}`;
        const fresh = makeToolGoal({ ...input, id });
        changeGoals(prev => prev.some(g => g.id === id)
            ? prev.map(g => {
                if (g.id !== id) return g;
                const next: YnabGoal = { ...g, name: input.name, targetAmount: input.amount };
                if (input.targetDate) next.targetDate = input.targetDate; else delete next.targetDate;
                return next;
            })
            : [...prev, fresh]);
        return id;
    };

    const markGoalPaid: PortfolioContextType['markGoalPaid'] = (goalId, paidAt) => {
        const expense = storedPlannedForecastExpenses?.find(e => e.ynabGoalId === goalId);
        changeGoals(prev => prev.map(g => g.id === goalId ? payGoal(g, ynabGoalAllocations, paidAt, expense) : g));
        setYnabGoalAllocations(prev => prev.filter(a => a.ynabGoalId !== goalId));
    };

    const reopenPaidGoal = (goalId: string) => {
        const goal = ynabGoals.find(g => g.id === goalId);
        if (!goal) return;
        const { allocations, expense } = undoPayment(goal);
        const back = allocations.filter(a => portfolios.some(p => p.id === a.portfolioId));
        changeGoals(prev => prev.map(g => g.id === goalId ? undoPayment(g).goal : g));
        setYnabGoalAllocations(prev => [...prev, ...back.filter(a => !prev.some(x => x.id === a.id))]);
        // The choices made on it in the Forecast come back too.
        if (expense) setStoredPlannedForecastExpenses(prev => prev && prev.map(e => e.ynabGoalId === goalId ? expense : e));
    };

    const linkToolGoal: PortfolioContextType['linkToolGoal'] = (goalId, categoryId) => {
        const category = ynabCategories.find(c => c.id === categoryId);
        const own = ynabGoals.find(g => g.id === categoryId);
        if (!own && !category) return false;
        // A category of the capex group belongs to it, as if the sync had read it.
        const read = category && goalFromCategory(category);
        if (read && category.groupId === ynabConfig?.goalsGroupId) delete read.origin;
        const linked = linkGoalToCategory({
            goals: ynabGoals, allocations: ynabGoalAllocations, expenses: storedPlannedForecastExpenses, goalMeta: wealthPlanSettings.goalMeta,
        }, goalId, own ?? read!);
        setYnabGoals(linked.goals);
        setYnabGoalAllocations(linked.allocations);
        setStoredPlannedForecastExpenses(linked.expenses);
        updateWealthPlan(prev => ({ ...prev, goalMeta: linked.goalMeta }));
        return true;
    };

    const setCategoryGoalTarget = (categoryId: string, target: { amount?: number | null; date?: string | null }) => {
        const category = ynabCategories.find(c => c.id === categoryId);
        changeGoals(prev => {
            const current = prev.find(g => g.id === categoryId) ?? (category ? goalFromCategory(category) : null);
            if (!current) return prev;
            const next: YnabGoal = { ...reopenGoal(current), targetSource: 'manual-override' };
            if ('amount' in target) {
                if (target.amount && target.amount > 0) next.targetAmount = target.amount;
                else delete next.targetAmount;
            }
            if ('date' in target) {
                if (target.date) next.targetDate = target.date;
                else delete next.targetDate;
            }
            return prev.some(g => g.id === categoryId)
                ? prev.map(g => g.id === categoryId ? next : g)
                : [...prev, next];
        });
    };

    const setYnabGoalCycle = (goalId: string, cycle: SinkingCycle | null) => {
        setYnabGoals(prev => prev.map(g => {
            if (g.id !== goalId) return g;
            const next: YnabGoal = { ...g };
            if (cycle && cycle.years > 0) next.cycle = cycle; else delete next.cycle;
            return next;
        }));
    };

    /**
     * Books the funding plan's orders as real Buy transactions.
     *
     * The cash side is applied here rather than left to the per-trade sync: the
     * plan knows each order's commission and, when the caller passes its wires,
     * both ends of every transfer — the money arriving at the broker and leaving
     * the account that sent it, fee included. Letting the gross-only sync run as
     * well would move the money twice. Orders that are not fully specified
     * (no price, broker or portfolio) are skipped and reported, never guessed at.
     */
    const registerYnabFundingOrders = (
        orders: FundingOrder[],
        opts?: { date?: string; creditTransfers?: FundingTransfer[] },
    ): { ok: boolean; registered: number; skipped: number; error?: string } => {
        const date = opts?.date || currentIsoDate();
        const registerable = orders.filter(isRegisterableOrder);
        const skipped = orders.length - registerable.length;
        if (registerable.length === 0) {
            return {
                ok: false,
                registered: 0,
                skipped,
                error: 'No order is ready to register: each one needs a price, a broker and a portfolio.',
            };
        }

        const { transactions: txs, liquidityDeltas: deltas } = buildFundingCommit(orders, {
            date,
            stamp: Date.now(),
            creditTransfers: opts?.creditTransfers,
        });

        addTransactionsBulk(txs, { skipCashSync: true });
        adjustBrokerLiquidity(deltas);
        return { ok: true, registered: txs.length, skipped };
    };

    // ── Broker ↔ YNAB account mapping ──────────────────────────────────
    // The relation is 1:1 on (budgetId, accountId), so assigning an account that
    // already backs another broker moves it rather than duplicating the balance
    // across two brokers. Brokers may be spread over several budgets.
    const setYnabAccountMapping = (brokerId: string, mapping: YnabAccountMapping | null) => {
        setYnabAccountMappings(prev => assignYnabAccountMapping(prev, brokerId, mapping));
    };

    // ── Off-budget map (preview configuration) ─────────────────────────
    // Linking goes through the write guard: an account it does not allow is
    // refused here, whatever the page offered. Clearing a link is always allowed.
    const guardAllowsLink = (cur: YnabTrackingConfig, accountId: string | null): boolean =>
        accountId === null || checkYnabWriteTarget(cur, { budgetId: ynabConfig?.budgetId ?? '', accountId }).ok;
    const setYnabTrackingBrokerSource = (brokerId: string, accountId: string | null) => {
        setYnabTrackingConfig(prev => {
            const cur = normalizeYnabTrackingConfig(prev);
            if (!guardAllowsLink(cur, accountId)) return cur;
            return { ...cur, brokerSources: withEntry(cur.brokerSources, brokerId, accountId) };
        });
    };
    const setYnabTrackingDestinationAccount = (destinationKey: string, accountId: string | null) => {
        setYnabTrackingConfig(prev => {
            const cur = normalizeYnabTrackingConfig(prev);
            if (!guardAllowsLink(cur, accountId)) return cur;
            return { ...cur, destinationAccounts: withEntry(cur.destinationAccounts, destinationKey, accountId) };
        });
    };
    const setYnabTrackingBrokerInclusion = (brokerId: string, included: boolean | null) => {
        setYnabTrackingConfig(prev => {
            const cur = normalizeYnabTrackingConfig(prev);
            const brokerInclusion = withEntry(cur.brokerInclusion, brokerId, included);
            const next: YnabTrackingConfig = { ...cur };
            if (Object.keys(brokerInclusion).length > 0) next.brokerInclusion = brokerInclusion;
            else delete next.brokerInclusion;
            return next;
        });
    };
    // Write guard. Changing the budget empties the account list: account ids
    // belong to a budget and do not carry over.
    const setYnabWriteGuardBudget = (budgetId: string | null) => {
        setYnabTrackingConfig(prev => {
            const cur = normalizeYnabTrackingConfig(prev);
            if ((budgetId ?? undefined) === cur.guardBudgetId) return cur;
            const next: YnabTrackingConfig = { ...cur };
            delete next.guardBudgetId;
            delete next.guardAccountIds;
            if (budgetId) { next.guardBudgetId = budgetId; next.guardAccountIds = []; }
            return next;
        });
    };
    const setYnabWriteGuardAccounts = (accountIds: string[]) => {
        setYnabTrackingConfig(prev => {
            const cur = normalizeYnabTrackingConfig(prev);
            if (!cur.guardBudgetId) return cur;
            return { ...cur, guardAccountIds: [...new Set(accountIds)] };
        });
    };

    // ── Write-back (the only path to YNAB writes) ──────────────────────
    const ynabMigratedBrokerIds = useMemo(
        () => migratedBrokerIds(ynabWriteLog, ynabConfig?.budgetId),
        [ynabWriteLog, ynabConfig?.budgetId],
    );

    const ynabWriteApi = (apiKey: string, budgetId: string): YnabWriteApi => ({
        listAccounts: () => ynabListAccounts(apiKey, budgetId),
        createTrackingAccount: name => ynabCreateTrackingAccount(apiKey, budgetId, name),
        createTransactions: txs => ynabCreateTransactions(apiKey, budgetId, txs),
        deleteTransaction: id => ynabDeleteTransaction(apiKey, budgetId, id),
        updateTransaction: (id, patch) => ynabUpdateTransaction(apiKey, budgetId, id, patch),
    });
    const recordWrite = (entry: YnabWriteLogEntry) => setYnabWriteLog(prev => upsertWriteLogEntry(normalizeYnabWriteLog(prev), entry));

    const executeYnabMigration = async (preview: MigrationPreview) => {
        if (!ynabConfig?.apiKey || !ynabConfig.budgetId) return { ok: false, error: 'YNAB not configured.' };
        if (preview.budgetId !== ynabConfig.budgetId) return { ok: false, error: 'The active budget changed since the preview.' };
        if (ynabWriting) return { ok: false, error: 'Another write to YNAB is in progress.' };
        setYnabWriting(true);
        try {
            const result = await executeMigration(ynabWriteApi(ynabConfig.apiKey, ynabConfig.budgetId), preview, ynabTrackingConfig, {
                report: recordWrite,
                // A destination the migration just created: allowed by the
                // guard (it was created under confirmation) and linked to it.
                onAccountCreated: (destinationKey, account) => setYnabTrackingConfig(prev => {
                    const cur = normalizeYnabTrackingConfig(prev);
                    return {
                        ...cur,
                        guardAccountIds: [...new Set([...(cur.guardAccountIds ?? []), account.id])],
                        destinationAccounts: { ...cur.destinationAccounts, [destinationKey]: account.id },
                    };
                }),
            });
            if (result.ok) {
                const frozenAt = new Date().toISOString();
                setYnabGoalQuotes(prev => [
                    ...normalizeYnabGoalQuotes(prev),
                    ...preview.quotes.map(q => ({ ...q, entryId: result.entry.id, frozenAt })),
                ]);
            }
            return { ok: result.ok, entry: result.entry, error: result.error };
        } finally {
            setYnabWriting(false);
        }
    };

    const executeYnabReassignment = async (preview: ReassignmentPreview) => {
        if (!ynabConfig?.apiKey || !ynabConfig.budgetId) return { ok: false, error: 'YNAB not configured.' };
        if (preview.budgetId !== ynabConfig.budgetId) return { ok: false, error: 'The active budget changed since the preview.' };
        if (ynabWriting) return { ok: false, error: 'Another write to YNAB is in progress.' };
        setYnabWriting(true);
        try {
            const result = await executeReassignment(ynabWriteApi(ynabConfig.apiKey, ynabConfig.budgetId), preview, ynabTrackingConfig, {
                report: recordWrite,
                onAccountCreated: (destinationKey, account) => setYnabTrackingConfig(prev => {
                    const cur = normalizeYnabTrackingConfig(prev);
                    return {
                        ...cur,
                        guardAccountIds: [...new Set([...(cur.guardAccountIds ?? []), account.id])],
                        destinationAccounts: { ...cur.destinationAccounts, [destinationKey]: account.id },
                    };
                }),
            });
            if (result.ok) {
                const frozenAt = new Date().toISOString();
                setYnabGoalQuotes(prev => [
                    ...normalizeYnabGoalQuotes(prev),
                    ...preview.quotes.map(q => ({ ...q, entryId: result.entry.id, frozenAt })),
                ]);
            }
            return { ok: result.ok, entry: result.entry, error: result.error };
        } finally {
            setYnabWriting(false);
        }
    };

    const executeYnabRevaluation = async (preview: RevaluationPreview, selected: Set<string>) => {
        if (!ynabConfig?.apiKey || !ynabConfig.budgetId) return { ok: false, error: 'YNAB not configured.' };
        if (preview.budgetId !== ynabConfig.budgetId) return { ok: false, error: 'The active budget changed since the preview.' };
        if (ynabWriting) return { ok: false, error: 'Another write to YNAB is in progress.' };
        setYnabWriting(true);
        try {
            const result = await executeRevaluation(ynabWriteApi(ynabConfig.apiKey, ynabConfig.budgetId), preview, selected, ynabTrackingConfig, { report: recordWrite });
            return { ok: result.ok, entry: result.entry, error: result.error };
        } finally {
            setYnabWriting(false);
        }
    };

    // Drops orphan shares from the ledger. Writes nothing to YNAB; it is logged
    // like every write, so it can be rolled back.
    const releaseYnabOrphanShares: PortfolioContextType['releaseYnabOrphanShares'] = orphans => {
        if (!ynabConfig?.budgetId) return { ok: false, error: 'YNAB not configured.' };
        if (orphans.length === 0) return { ok: false, error: 'Nothing to release.' };
        const { entry, quotes } = buildOrphanRelease(orphans, { entryId: crypto.randomUUID(), budgetId: ynabConfig.budgetId, now: new Date().toISOString() });
        recordWrite(entry);
        setYnabGoalQuotes(prev => [...normalizeYnabGoalQuotes(prev), ...quotes]);
        return { ok: true };
    };

    const consumePortfolioCash: PortfolioContextType['consumePortfolioCash'] = (portfolioId, spentByBroker) => {
        const total = Object.values(spentByBroker).reduce((sum, v) => sum + Math.max(0, v || 0), 0);
        if (total <= 0) return;
        setPortfolios(prev => prev.map(p => p.id !== portfolioId || !(p.liquidity && p.liquidity > 0) ? p
            : { ...p, liquidity: Math.max(0, Math.round((p.liquidity - total) * 100) / 100) }));
        Object.entries(spentByBroker).forEach(([brokerId, spent]) => {
            const earmarked = brokers.find(b => b.id === brokerId)?.liquidityAllocations?.[portfolioId] ?? 0;
            if (earmarked > 0 && spent > 0) parkResidue(brokerId, portfolioId, -Math.min(earmarked, spent));
        });
    };

    const recordOperation: PortfolioContextType['recordOperation'] = record =>
        setOperations(prev => addOperationRecord(normalizeOperations(prev), { ...record, id: crypto.randomUUID(), at: record.at ?? new Date().toISOString() }));

    const capexTargetState = (c: YnabCategory): YnabCategoryTargetState => ({
        target: c.target ?? null, balance: milliunitsToEur(c.balanceMilliunits), assigned: milliunitsToEur(c.budgetedMilliunits ?? 0),
    });

    const readCapexNotes: PortfolioContextType['readCapexNotes'] = async () => {
        if (!ynabConfig?.apiKey || !ynabConfig.budgetId) return { ok: false, error: 'YNAB not configured.' };
        if (!ynabConfig.goalsGroupId) return { ok: false, error: 'Select the Planned Capex category group first.' };
        const res = await ynabGetGoalCategories(ynabConfig.apiKey, ynabConfig.budgetId, ynabConfig.goalsGroupId);
        if (!res.success || !res.data) return { ok: false, error: res.error || 'Failed to fetch capex categories.' };
        const notes = new Map<string, FreshCapexCategory>(res.data.map(c => [c.id, { note: c.note ?? null, rawName: c.rawName ?? c.name, targetState: capexTargetState(c) }]));
        // What YNAB already has needs no write: the stored state catches up
        // with it — the name always, the note when its [PRB] line is in line
        // with the target (a line edited in YNAB stays one until the sync).
        setYnabGoals(prev => prev.map(g => {
            const c = notes.get(g.id);
            if (!c) return g;
            const next: YnabGoal = { ...g };
            if (stripInvestedTag(c.rawName).tagged) next.ynabInvestedTag = true; else delete next.ynabInvestedTag;
            next.ynabTargetState = c.targetState;
            const prb = parsePrbLine(c.note);
            if (prb && prb.amount === (g.targetAmount ?? null) && prb.date === (g.targetDate?.slice(0, 10) ?? null)) next.ynabNote = c.note ?? undefined;
            return next;
        }));
        return { ok: true, notes };
    };

    // What each written capex now has in YNAB, kept on the goal: the next
    // comparison starts from it.
    type CapexState = { note?: string | null; rawName?: string; target?: YnabCategoryTarget | null };
    const storeCapexState = (written: Map<string, CapexState>, targetSource?: YnabGoal['targetSource']) =>
        setYnabGoals(prev => prev.map(g => {
            const w = written.get(g.id);
            if (!w) return g;
            const next: YnabGoal = { ...g };
            if ('note' in w) {
                if (w.note) next.ynabNote = w.note; else delete next.ynabNote;
                if (targetSource) next.targetSource = targetSource;
            }
            if (w.rawName !== undefined) {
                if (stripInvestedTag(w.rawName).tagged) next.ynabInvestedTag = true; else delete next.ynabInvestedTag;
            }
            if (w.target !== undefined) {
                next.ynabTargetState = { balance: g.cashCoverage, assigned: 0, ...g.ynabTargetState, target: w.target };
                if (w.target?.type === 'MF') next.ynabMonthlyFunding = w.target.amount; else delete next.ynabMonthlyFunding;
            }
            return next;
        }));

    const writeCapexNotes: PortfolioContextType['writeCapexNotes'] = async rows => {
        if (!ynabConfig?.apiKey || !ynabConfig.budgetId) return { ok: false, written: 0, error: 'YNAB not configured.' };
        if (ynabWriting) return { ok: false, written: 0, error: 'Another write to YNAB is in progress.' };
        const guard = checkYnabGuardBudget(ynabTrackingConfig, ynabConfig.budgetId);
        if (!guard.ok) return { ok: false, written: 0, error: guard.message };
        const toWrite = rows.filter(r => r.status === 'write');
        if (toWrite.length === 0) return { ok: false, written: 0, error: 'Nothing to write.' };
        const { apiKey, budgetId } = ynabConfig;
        const stamp = new Date().toISOString();
        let entry: YnabWriteLogEntry = {
            id: crypto.randomUUID(), kind: 'note', budgetId, brokerId: '',
            label: `Capex categories (${toWrite.length})`, date: stamp.slice(0, 10), createdAt: stamp, updatedAt: stamp,
            status: 'pending', createdAccounts: [], transactions: [], notes: [],
        };
        recordWrite(entry);
        setYnabWriting(true);
        const written = new Map<string, CapexState>();
        let error: string | undefined;
        try {
            for (const r of toWrite) {
                const before = r.targetBefore?.target ?? null;
                const patch = {
                    ...(r.after !== null ? { note: r.after } : {}), ...(r.nameAfter !== null ? { name: r.nameAfter } : {}),
                    ...(r.targetAfter ? categoryTargetPatch(before, r.targetAfter) : {}),
                };
                const res = await ynabUpdateCategory(apiKey, budgetId, r.goalId, patch);
                if (!res.success) { error = `${r.name}: ${res.error ?? 'the write failed.'}`; break; }
                // YNAB decides how a target repeats: a total it made monthly would
                // ask for the whole capex every month, so it is put back at once.
                let target = r.targetAfter ? res.data?.target ?? null : undefined;
                let targetWritten = !!r.targetAfter;
                if (r.targetAfter && !targetTaken(r.targetAfter, target ?? null)) {
                    const undo = await ynabUpdateCategory(apiKey, budgetId, r.goalId, restoreTargetPatch(before, r.targetAfter));
                    if (undo.success) { target = undo.data?.target ?? null; targetWritten = false; }
                    error = `${r.name}: YNAB did not take the target as a single amount by its date. ${undo.success ? 'It is back as it was' : 'It could not be put back: check it in YNAB'}.${before ? '' : ' Set a target with a due date there once, then sync.'}`;
                }
                // The name is kept even when left as it is: YNAB has it so. The
                // note only when written: an edit made in YNAB stays one.
                written.set(r.goalId, {
                    ...(r.after !== null ? { note: res.data?.note ?? r.after } : {}),
                    rawName: res.data?.name ?? r.nameAfter ?? r.nameBefore,
                    ...(target !== undefined ? { target } : {}),
                });
                entry = {
                    ...entry, updatedAt: new Date().toISOString(),
                    notes: [...(entry.notes ?? []), {
                        categoryId: r.goalId, categoryName: r.name,
                        ...(r.after !== null ? { previousNote: r.before, note: r.after } : {}),
                        ...(r.nameAfter !== null ? { previousName: r.nameBefore, name: r.nameAfter } : {}),
                        ...(targetWritten ? { previousTarget: before, target: r.targetAfter! } : {}),
                    }],
                };
                recordWrite(entry);
                if (error) break;
            }
        } finally {
            entry = { ...entry, updatedAt: new Date().toISOString(), status: error ? 'failed' : 'applied', ...(error ? { error } : {}) };
            recordWrite(entry);
            // A written note now carries the target.
            storeCapexState(written, 'parsed-note');
            setYnabWriting(false);
        }
        return { ok: !error, written: written.size, error };
    };

    // Puts back the notes, names and targets a 'note' entry replaced, newest first.
    const rollbackCapexNotes = async (entry: YnabWriteLogEntry) => {
        if (!ynabConfig?.apiKey) return { ok: false, error: 'YNAB not configured.' };
        const guard = checkYnabGuardBudget(ynabTrackingConfig, entry.budgetId);
        if (!guard.ok) return { ok: false, error: guard.message };
        const remaining = [...(entry.notes ?? [])];
        const restored = new Map<string, CapexState>();
        let error: string | undefined;
        while (remaining.length > 0) {
            const n = remaining[remaining.length - 1];
            const patch = {
                ...(n.note !== undefined ? { note: n.previousNote ?? '' } : {}),
                ...(n.name !== undefined && n.previousName ? { name: n.previousName } : {}),
                ...(n.target ? restoreTargetPatch(n.previousTarget ?? null, n.target) : {}),
            };
            const res = await ynabUpdateCategory(ynabConfig.apiKey, entry.budgetId, n.categoryId, patch);
            if (!res.success) { error = `${n.categoryName}: ${res.error ?? 'the write failed.'}`; break; }
            restored.set(n.categoryId, {
                ...(n.note !== undefined ? { note: n.previousNote ?? null } : {}),
                ...(n.name !== undefined && n.previousName ? { rawName: n.previousName } : {}),
                ...(n.target ? { target: res.data?.target ?? null } : {}),
            });
            remaining.pop();
        }
        storeCapexState(restored);
        const stamp = new Date().toISOString();
        recordWrite(error
            ? { ...entry, notes: remaining, status: 'rollback-partial', error, updatedAt: stamp }
            : { ...entry, status: 'rolled-back', rolledBackAt: stamp, error: undefined, updatedAt: stamp });
        return { ok: !error, error, accountsLeft: [] };
    };

    const rollbackYnabWrite = async (entryId: string) => {
        const entry = ynabWriteLog.find(e => e.id === entryId);
        if (!entry) return { ok: false, error: 'Write not found in the log.' };
        // Newest first: a later write on the same accounts is undone before this one.
        const dependents = rollbackDependents(ynabWriteLog, entryId);
        if (dependents.length > 0) {
            return { ok: false, error: `Roll back first: ${dependents.map(e => e.label).join(', ')}.` };
        }
        if (!ynabConfig?.apiKey) return { ok: false, error: 'YNAB not configured.' };
        if (ynabWriting) return { ok: false, error: 'Another write to YNAB is in progress.' };
        if (entry.kind === 'note') {
            setYnabWriting(true);
            try { return await rollbackCapexNotes(entry); } finally { setYnabWriting(false); }
        }
        setYnabWriting(true);
        try {
            const result = await rollbackWriteEntry(ynabWriteApi(ynabConfig.apiKey, entry.budgetId), entry, ynabTrackingConfig, { report: recordWrite });
            if (result.ok) setYnabGoalQuotes(prev => normalizeYnabGoalQuotes(prev).filter(q => q.entryId !== entryId));
            return { ok: result.ok, error: result.error, accountsLeft: result.accountsLeft };
        } finally {
            setYnabWriting(false);
        }
    };

    // Refresh the cached list of budgets reachable with the stored token, so the
    // broker mapping UI can offer them all without re-running "Verify".
    const refreshYnabBudgets = async (): Promise<{ ok: boolean; budgets?: YnabBudgetRef[]; error?: string }> => {
        if (!ynabConfig?.apiKey) return { ok: false, error: 'YNAB not configured.' };
        const res = await ynabListBudgets(ynabConfig.apiKey);
        if (!res.success || !res.data) return { ok: false, error: res.error || 'Unable to load YNAB budgets.' };
        const budgets: YnabBudgetRef[] = res.data.map(b => ({ id: b.id, name: b.name, currencyIso: b.currencyIso }));
        setYnabConfigState(prev => prev ? { ...prev, budgets } : prev);
        return { ok: true, budgets };
    };

    const listYnabAccounts = async (budgetId?: string): Promise<{ ok: boolean; accounts?: YnabAccountSummary[]; error?: string }> => {
        const targetBudgetId = budgetId || ynabConfig?.budgetId;
        if (!ynabConfig?.apiKey || !targetBudgetId) {
            return { ok: false, error: 'YNAB not configured.' };
        }
        const res = await ynabListAccounts(ynabConfig.apiKey, targetBudgetId);
        if (!res.success || !res.data) return { ok: false, error: res.error || 'Unable to load YNAB accounts.' };
        return { ok: true, accounts: res.data };
    };

    // Build the preview of the liquidity update. Two sources feed it, and each
    // one produces its own row so they can be applied independently:
    //  - YNAB: broker liquidity ← the mapped account's working balance
    //    (cleared + uncleared), the figure YNAB shows per account. Mappings may
    //    span several budgets: each one is fetched once, and a budget that
    //    fails leaves its rows visible but not applicable.
    //  - Remuneration: the interest the broker's own plan has accrued since the
    //    last period the app accounted for, net of the withholding.
    // A broker with both gets one row in each section. They are not mutually
    // exclusive — the caller picks — but the bank balance normally already
    // contains the interest it paid, so `overlaps` flags the double count.
    const prepareBrokerLiquiditySync = async (): Promise<{ ok: boolean; rows?: BrokerLiquiditySyncRow[]; error?: string; reason?: 'empty' }> => {
        const mappings = normalizeYnabAccountMappings(ynabAccountMappings, ynabConfig?.budgetId);
        const budgetIds = [...groupMappingsByBudget(mappings).keys()];
        const canReadYnab = budgetIds.length > 0 && !!ynabConfig?.apiKey;

        const asOf = currentIsoDate();
        const accrualByBroker = new Map<string, BrokerAccrual>();
        for (const broker of brokers) {
            const accrual = computeBrokerAccrual(broker, asOf);
            if (accrual) accrualByBroker.set(broker.id, accrual);
        }

        if (!canReadYnab && accrualByBroker.size === 0) {
            if (budgetIds.length > 0) return { ok: false, error: 'YNAB not configured.' };
            return {
                ok: false,
                reason: 'empty',
                error: brokers.some(b => isRemunerationActive(b.remuneration))
                    ? 'Every remunerated broker is up to date: no credit date has come around since the last update.'
                    : 'No broker is mapped to a YNAB account, and none is remunerated. Set a mapping up in Settings › YNAB Integration, or give a broker a remuneration plan.',
            };
        }

        const allocatedTotalOf = (broker: Broker) =>
            Object.values(broker.liquidityAllocations || {}).reduce((s, v) => s + v, 0);

        try {
            setBrokerLiquiditySyncing(true);
            const accountsByBudget = new Map<string, Map<string, YnabAccountSummary>>();
            if (canReadYnab) {
                const perBudget = await ynabListAccountsByBudget(ynabConfig!.apiKey, budgetIds);
                // Every budget failed: without any interest to fall back on there
                // is nothing to preview, so surface the first error instead.
                if (budgetIds.every(id => !perBudget.get(id)?.success) && accrualByBroker.size === 0) {
                    const firstError = budgetIds.map(id => perBudget.get(id)?.error).find(Boolean);
                    return { ok: false, error: firstError || 'Unable to load YNAB accounts.' };
                }
                for (const budgetId of budgetIds) {
                    const res = perBudget.get(budgetId);
                    if (res?.success && res.data) {
                        accountsByBudget.set(budgetId, new Map(res.data.map(a => [a.id, a])));
                    }
                }
            }
            const budgetNameById = new Map((ynabConfig?.budgets ?? []).map(b => [b.id, b.name]));

            const rows: BrokerLiquiditySyncRow[] = [];
            for (const broker of brokers) {
                // With YNAB out of reach (no token) a mapping cannot be honoured,
                // so the broker falls back to its own remuneration, if any.
                const mapping = canReadYnab ? mappings[broker.id] : undefined;
                const current = broker.currentLiquidity || 0;
                const interest = accrualByBroker.get(broker.id);
                const overlaps = !!mapping && !!interest;

                if (mapping) {
                    const accountsOfBudget = accountsByBudget.get(mapping.budgetId);
                    const account = accountsOfBudget?.get(mapping.accountId);
                    const newLiquidity = account
                        ? Math.round(milliunitsToEur(account.balanceMilliunits) * 100) / 100
                        : current;
                    const status: BrokerLiquiditySyncRow['status'] = account
                        ? 'ok'
                        : accountsOfBudget ? 'account-missing' : 'budget-missing';
                    rows.push({
                        id: `ynab:${broker.id}`,
                        brokerId: broker.id,
                        brokerName: broker.name,
                        kind: 'ynab',
                        overlaps,
                        ynabBudgetId: mapping.budgetId,
                        ynabBudgetName: budgetNameById.get(mapping.budgetId)
                            ?? (mapping.budgetId === ynabConfig?.budgetId ? (ynabConfig?.budgetName || mapping.budgetId) : mapping.budgetId),
                        ynabAccountId: mapping.accountId,
                        ynabAccountName: account?.name
                            ?? (status === 'budget-missing' ? '(budget unavailable)' : '(no longer in YNAB)'),
                        currentLiquidity: current,
                        newLiquidity,
                        delta: Math.round((newLiquidity - current) * 100) / 100,
                        status,
                        allocatedTotal: allocatedTotalOf(broker),
                    });
                }

                if (interest) {
                    rows.push({
                        id: `interest:${broker.id}`,
                        brokerId: broker.id,
                        brokerName: broker.name,
                        kind: 'interest',
                        overlaps,
                        interest,
                        currentLiquidity: current,
                        newLiquidity: Math.round((current + interest.amount) * 100) / 100,
                        delta: interest.amount,
                        status: 'ok',
                        allocatedTotal: allocatedTotalOf(broker),
                    });
                }
            }
            return { ok: true, rows };
        } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
        } finally {
            setBrokerLiquiditySyncing(false);
        }
    };

    const brokerCashSources = useMemo(() => buildBrokerCashSources({
        history: brokerCashHistory,
        mappings: normalizeYnabAccountMappings(ynabAccountMappings, ynabConfig?.budgetId),
        tracking: ynabTrackingConfig,
        writeLog: ynabWriteLog,
        budgetId: ynabConfig?.budgetId,
    }), [brokerCashHistory, ynabAccountMappings, ynabTrackingConfig, ynabWriteLog, ynabConfig?.budgetId]);

    // A broker that can't be read keeps the movements it had.
    const refreshBrokerCashHistory = async () => {
        const apiKey = ynabConfig?.apiKey;
        const mappings = Object.entries(normalizeYnabAccountMappings(ynabAccountMappings, ynabConfig?.budgetId));
        if (!apiKey || mappings.length === 0) return;
        const accounts = await ynabListAccountsByBudget(apiKey, mappings.map(([, m]) => m.budgetId));
        const fetchedAt = new Date().toISOString();
        const read: BrokerCashHistory = {};
        await Promise.all(mappings.map(async ([brokerId, m]) => {
            const found = accounts.get(m.budgetId)?.data?.find(a => a.id === m.accountId);
            if (!found) return;
            const res = await ynabListAccountMovements(apiKey, m.budgetId, m.accountId);
            if (res.success && res.data) read[brokerId] = { account: mappingKey(m), onBudget: found.onBudget, movements: res.data, fetchedAt };
            else console.warn(`Broker cash history not read from YNAB: ${res.error}`);
        }));
        if (Object.keys(read).length > 0) setBrokerCashHistory(prev => ({ ...prev, ...read }));
    };

    // Apply the picked rows. A broker can carry one of each kind: the YNAB
    // balance replaces its liquidity, the interest is then added on top, so
    // picking both yields "bank balance + interest".
    //
    // The accrual watermark moves only when the interest is actually credited.
    // An interest row left unchecked stays pending and is offered again at the
    // next update: taking a YNAB balance never silently swallows it.
    const applyBrokerLiquiditySync = (
        rows: BrokerLiquiditySyncRow[],
    ): { ok: boolean; updated: number; interest: number; fromYnab: number; credits: number } => {
        const applicable = rows.filter(r => r.status === 'ok');
        if (applicable.length === 0) return { ok: true, updated: 0, interest: 0, fromYnab: 0, credits: 0 };

        const pickedByBroker = new Map<string, BrokerLiquiditySyncRow[]>();
        for (const row of applicable) {
            const list = pickedByBroker.get(row.brokerId);
            if (list) list.push(row);
            else pickedByBroker.set(row.brokerId, [row]);
        }
        const creditedRows = applicable.filter(r => r.kind === 'interest');
        const interestTotal = Math.round(creditedRows.reduce((s, r) => s + (r.interest?.amount || 0), 0) * 100) / 100;
        const ynabRows = applicable.filter(r => r.kind === 'ynab');

        setBrokers(prev => prev.map(b => {
            const picked = pickedByBroker.get(b.id);
            if (!picked) return b;
            let liquidity = b.currentLiquidity || 0;
            const ynabRow = picked.find(r => r.kind === 'ynab');
            if (ynabRow) liquidity = ynabRow.newLiquidity;
            const interestRow = picked.find(r => r.kind === 'interest');
            if (interestRow?.interest) liquidity += interestRow.interest.amount;

            const next: Broker = { ...b, currentLiquidity: Math.round(liquidity * 100) / 100 };
            if (interestRow?.interest && b.remuneration) {
                next.remuneration = {
                    ...b.remuneration,
                    lastCreditDate: interestRow.interest.toDate,
                    totalAccrued: Math.round(((b.remuneration.totalAccrued || 0) + interestRow.interest.amount) * 100) / 100,
                };
            }
            return next;
        }));
        if (ynabRows.length > 0) {
            setYnabConfigState(prev => prev ? { ...prev, lastAccountsSyncAt: new Date().toISOString() } : prev);
            void refreshBrokerCashHistory();
        }
        return {
            ok: true,
            updated: pickedByBroker.size,
            interest: interestTotal,
            fromYnab: ynabRows.length,
            credits: creditedRows.length,
        };
    };

    // Sync the rolling 12-month spending window of one budget (the one the
    // Summary is analysing by default). Months already in that budget's history
    // are not refetched, except the 2 most recent (late YNAB edits); months that
    // fell out of the window are pruned to cap storage. Other budgets' histories
    // are left untouched.
    const syncYnabSpending = async (budgetId?: string): Promise<{ ok: boolean; error?: string }> => {
        const targetBudgetId = budgetId || ynabSummaryBudgetId;
        if (!ynabConfig?.apiKey || !targetBudgetId) {
            return { ok: false, error: 'YNAB not configured.' };
        }
        try {
            setYnabSpendingSyncing(true);
            const window = rollingMonthsIso(12);
            const current = ynabSpendingHistoryByBudget[targetBudgetId] ?? [];
            const known = new Set(current.map(s => s.month));
            const recent = new Set(window.slice(-2));
            const toFetch = window.filter(m => recent.has(m) || !known.has(m));
            const res = await ynabGetMonthlySnapshots(ynabConfig.apiKey, targetBudgetId, toFetch);
            if (!res.success || !res.data) {
                return { ok: false, error: res.error || 'Error during synchronization.' };
            }
            const byMonth = new Map(current.map(s => [s.month, s]));
            for (const snap of res.data) byMonth.set(snap.month, snap);
            const windowSet = new Set(window);
            const next = [...byMonth.values()]
                .filter(s => windowSet.has(s.month))
                .sort((a, b) => a.month.localeCompare(b.month));
            setStoredYnabSpendingHistory(prev => ({
                ...(Array.isArray(prev) ? {} : prev),
                [targetBudgetId]: next,
            }));
            return { ok: true };
        } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
        } finally {
            setYnabSpendingSyncing(false);
        }
    };

    // Switching the analysed budget is Summary-local: the primary budget, and
    // with it categories, Goals and the forecast, stays where it is.
    const setYnabSummaryBudget = (budgetId: string) => {
        setYnabConfigState(prev => prev ? { ...prev, summaryBudgetId: budgetId } : prev);
    };

    const setYnabBudgetOwner = (budgetId: string, owner: string) => {
        setYnabBudgetOwners(prev => ({ ...prev, [budgetId]: owner }));
    };

    const setYnabGroupMacro = (groupId: string, macro: YnabMacroCategory | null) => {
        setYnabMacroMappings(prev => {
            const groups = { ...prev.groups };
            if (macro === null) delete groups[groupId];
            else groups[groupId] = macro;
            return { ...prev, groups };
        });
    };

    const setYnabCategoryMacro = (categoryId: string, macro: YnabMacroCategory | null) => {
        setYnabMacroMappings(prev => {
            const categories = { ...prev.categories };
            if (macro === null) delete categories[categoryId];
            else categories[categoryId] = macro;
            return { ...prev, categories };
        });
    };

    const setYnabCategoryLinkedBudget = (categoryId: string, budgetId: string | null) => {
        setYnabMacroMappings(prev => {
            const linkedBudgets = { ...(prev.linkedBudgets ?? {}) };
            const linkedCategories = { ...(prev.linkedCategories ?? {}) };
            if (budgetId === null) delete linkedBudgets[categoryId];
            else { linkedBudgets[categoryId] = budgetId; delete linkedCategories[categoryId]; }
            return { ...prev, linkedBudgets, linkedCategories };
        });
    };

    // A category paying for one specific category of another budget: one
    // link or the other, never both.
    const setYnabCategoryLinkedCategory = (categoryId: string, target: YnabLinkedCategory | null) => {
        setYnabMacroMappings(prev => {
            const linkedBudgets = { ...(prev.linkedBudgets ?? {}) };
            const linkedCategories = { ...(prev.linkedCategories ?? {}) };
            if (target === null) delete linkedCategories[categoryId];
            else { linkedCategories[categoryId] = target; delete linkedBudgets[categoryId]; }
            return { ...prev, linkedBudgets, linkedCategories };
        });
    };

    const setYnabGroupDecision = (groupId: string, decision: YnabDecisionHorizon | null) => {
        setYnabMacroMappings(prev => {
            const decisionGroups = { ...(prev.decisionGroups ?? {}) };
            if (decision === null) delete decisionGroups[groupId];
            else decisionGroups[groupId] = decision;
            return { ...prev, decisionGroups };
        });
    };

    const setYnabCategoryDecision = (categoryId: string, decision: YnabDecisionHorizon | null) => {
        setYnabMacroMappings(prev => {
            const decisionCategories = { ...(prev.decisionCategories ?? {}) };
            if (decision === null) delete decisionCategories[categoryId];
            else decisionCategories[categoryId] = decision;
            return { ...prev, decisionCategories };
        });
    };

    const disconnectYnab = () => {
        setYnabConfigState(null);
        setYnabCategories([]);
        setYnabMappings([]);
        setYnabAccountMappings({});
        setBrokerCashHistory({});
        setYnabTrackingConfig(EMPTY_YNAB_TRACKING_CONFIG);
        // Goals created here never came from YNAB: they stay, with their investments.
        const kept = ynabGoals.filter(isToolGoal);
        setYnabGoals(kept);
        setYnabGoalAllocations(prev => prev.filter(a => kept.some(g => g.id === a.ynabGoalId)));
        setStoredYnabSpendingHistory({});
        setYnabMacroMappings({ groups: {}, categories: {} });
    };

    // ── YNAB Goals (entità separata dai Goal manuali del tool) ──────────

    const listYnabCategoryGroups = async (): Promise<{ ok: boolean; groups?: YnabCategoryGroupSummary[]; error?: string }> => {
        if (!ynabConfig?.apiKey || !ynabConfig?.budgetId) {
            return { ok: false, error: 'YNAB not configured.' };
        }
        const result = await ynabListGroups(ynabConfig.apiKey, ynabConfig.budgetId);
        if (result.success && result.data) return { ok: true, groups: result.data };
        return { ok: false, error: result.error };
    };

    const setYnabGoalsGroup = (groupId: string, groupName: string) => {
        setYnabConfigState(prev => prev ? { ...prev, goalsGroupId: groupId, goalsGroupName: groupName } : prev);
    };

    const prepareYnabGoalsSync = async (): Promise<{ ok: boolean; candidates?: YnabGoalSyncCandidate[]; error?: string }> => {
        if (!ynabConfig?.apiKey || !ynabConfig?.budgetId) {
            return { ok: false, error: 'YNAB not configured.' };
        }
        if (!ynabConfig?.goalsGroupId) {
            return { ok: false, error: 'Select the Planned Capex category group first.' };
        }
        try {
            setYnabGoalsSyncing(true);
            const res = await ynabGetGoalCategories(ynabConfig.apiKey, ynabConfig.budgetId, ynabConfig.goalsGroupId);
            if (!res.success || !res.data) {
                return { ok: false, error: res.error || 'Failed to fetch capex categories.' };
            }
            const existingById = new Map<string, YnabGoal>();
            for (const g of ynabGoals) existingById.set(g.id, g);

            const candidates: YnabGoalSyncCandidate[] = res.data.map(cat => {
                const parsed = parseGoalDescriptor(cat.name, cat.note);
                const native = nativeGoalTarget(cat);
                const existing = existingById.get(cat.id) ?? null;
                // Name/note parse → YNAB's own goal target → what YNAB Goals
                // already holds, per field: a re-sync proposes the values that
                // are already there instead of blanking them.
                const resolved = resolveGoalTarget(parsed, native, existing);
                return {
                    ynabCategoryId: cat.id,
                    ynabCategoryName: cat.name,
                    // "Laptop - 1800€ - 2031" is stored as "Laptop": the
                    // amount and date live in their own fields.
                    parsedName: parsed.name ?? cat.name,
                    rawNote: cat.note ?? null,
                    investedTag: !!cat.rawName,
                    targetState: capexTargetState(cat),
                    parsedAmount: resolved.amount,
                    parsedDate: resolved.date,
                    amountSource: resolved.amountSource,
                    dateSource: resolved.dateSource,
                    confidence: resolved.confidence,
                    ynabTargetAmount: native.amount,
                    ynabTargetDate: native.date,
                    cashCoverage: milliunitsToEur(cat.balanceMilliunits),
                    ynabMonthlyFunding: cat.goalType === 'MF' && typeof cat.goalTargetMilliunits === 'number'
                        ? milliunitsToEur(cat.goalTargetMilliunits)
                        : null,
                    ynabActivityThisMonth: typeof cat.activityMilliunits === 'number'
                        ? milliunitsToEur(cat.activityMilliunits)
                        : null,
                    goalType: cat.goalType ?? null,
                    matchedYnabGoalId: existing?.id ?? null,
                    parsedSource: resolved.source,
                    existingTargetSource: existing?.targetSource ?? null,
                    existingTargetAmount: existing?.targetAmount ?? null,
                    existingTargetDate: existing?.targetDate ?? null,
                    action: existing ? 'update' : 'create',
                };
            });

            const order = { low: 0, medium: 1, high: 2 } as const;
            candidates.sort((a, b) => order[a.confidence] - order[b.confidence]);
            return { ok: true, candidates };
        } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
        } finally {
            setYnabGoalsSyncing(false);
        }
    };

    const applyYnabGoalsSync = (candidates: YnabGoalSyncCandidate[]) => {
        if (!ynabConfig?.budgetId) {
            return { ok: false as const, error: 'YNAB not configured.' };
        }
        const now = new Date().toISOString();
        const { goals: nextGoals, report } = mergeYnabGoalsFromCandidates(ynabGoals, candidates, {
            heldGoalIds: goalsHoldingShares(ynabGoalQuotes),
            budgetId: ynabConfig.budgetId,
            allocations: ynabGoalAllocations,
            now,
        });
        changeGoals(() => nextGoals);
        setYnabConfigState(prev => prev ? { ...prev, lastGoalsSyncAt: now } : prev);
        return { ok: true as const, report, goals: nextGoals };
    };

    const deleteYnabGoal = (ynabGoalId: string) => {
        const hasAllocs = ynabGoalAllocations.some(a => a.ynabGoalId === ynabGoalId);
        if (hasAllocs) {
            return { ok: false as const, error: 'Remove allocations linked to this planned capex first.' };
        }
        // Its YNAB account still holds investments: deleting it here would leave
        // them there with no goal to answer for them.
        if (goalHeldUnits(ynabGoalQuotes, ynabGoalId) > 1e-9) {
            return { ok: false as const, error: 'This capex still holds investments in its YNAB account. Move them with Reassign (YNAB Writeback page) before deleting it.' };
        }
        changeGoals(prev => prev.filter(g => g.id !== ynabGoalId));
        if (wealthPlanSettings.goalMeta[ynabGoalId]) updateWealthPlan(prev => {
            const goalMeta = { ...prev.goalMeta };
            delete goalMeta[ynabGoalId];
            return { ...prev, goalMeta };
        });
        return { ok: true as const };
    };

    // Portfolio current value (somma del valore corrente degli asset più la cash assegnata)
    const portfolioCurrentValue = useMemo(() => {
        const map = new Map<string, number>();
        for (const a of assets) {
            const txs = transactions.filter(t => t.ticker === a.ticker);
            const byPortfolio = new Map<string, number>();
            const totalQty = txs.reduce((s, t) => s + (t.direction === 'Buy' ? t.amount : t.direction === 'Sell' ? -t.amount : 0), 0);
            if (totalQty <= 0) continue;
            for (const t of txs) {
                if (!t.portfolioId) continue;
                const delta = t.direction === 'Buy' ? t.amount : t.direction === 'Sell' ? -t.amount : 0;
                byPortfolio.set(t.portfolioId, (byPortfolio.get(t.portfolioId) || 0) + delta);
            }
            for (const [pid, qty] of byPortfolio) {
                if (qty <= 0) continue;
                const share = qty / totalQty;
                const value = (a.currentValue || 0) * share;
                map.set(pid, (map.get(pid) || 0) + value);
            }
        }
        for (const b of brokers) {
            if (!b.liquidityAllocations) continue;
            for (const [pid, amt] of Object.entries(b.liquidityAllocations)) {
                if (!amt) continue;
                map.set(pid, (map.get(pid) || 0) + amt);
            }
        }
        for (const p of portfolios) {
            if (typeof p.liquidity === 'number' && p.liquidity > 0) {
                map.set(p.id, (map.get(p.id) || 0) + p.liquidity);
            }
        }
        return map;
    }, [assets, transactions, brokers, portfolios]);

    const getPortfolioAllocationSummary = (portfolioId: string, group?: boolean) => {
        const ids = allocationPortfolioIds({ portfolioId, group }, portfolios);
        const currentValue = ids.reduce((s, id) => s + (portfolioCurrentValue.get(id) || 0), 0);
        const here = memberGoalAllocations.filter(a => ids.includes(a.portfolioId));
        const allocated = here.reduce((s, a) => s + a.amount, 0);
        // A goal on the whole portfolio gives way to amounts in €: it is no limit to them.
        const available = Math.max(0, currentValue - here.filter(a => !a.whole).reduce((s, a) => s + a.amount, 0));
        const over = allocated - currentValue;
        const drift = Math.abs(over) < 0.01 ? 0 : over;
        return { allocated, available, drift, currentValue };
    };

    const getYnabGoalAllocations = (ynabGoalId: string) => {
        return withWholeAmounts(ynabGoalAllocations.filter(a => a.ynabGoalId === ynabGoalId), memberGoalAllocations);
    };

    const addAllocation = (input: { portfolioId: string; ynabGoalId: string; amount: number; ticker?: string; group?: boolean; whole?: boolean; allowOverallocation?: boolean }) => {
        const { portfolioId, ynabGoalId, group, whole, allowOverallocation } = input;
        const ticker = group || whole ? undefined : input.ticker;
        const amount = whole ? 0 : input.amount;
        if (!whole && !(amount > 0)) return { ok: false as const, error: 'Amount must be greater than zero.' };
        if (!portfolios.some(p => p.id === portfolioId)) return { ok: false as const, error: 'Portfolio not found.' };
        if (!ynabGoals.some(g => g.id === ynabGoalId)) return { ok: false as const, error: 'Planned capex not found.' };
        const taken = whole && wholeTakenBy({ portfolioId, group }, ynabGoalAllocations, ynabGoals, portfolios);
        if (taken) return { ok: false as const, error: `"${taken.name}" already takes the whole of it.` };
        const summary = getPortfolioAllocationSummary(portfolioId, group);
        // On a row of an amount-mode portfolio the amount is the € the row must
        // reach, not value set aside today — it may well exceed what is held.
        const isRowTarget = !!ticker && portfolios.find(p => p.id === portfolioId)?.targetMode === 'amount';
        if (!isRowTarget && amount > summary.available && !allowOverallocation) {
            return {
                ok: false as const,
                error: `Available: €${summary.available.toFixed(2)} of €${summary.currentValue.toFixed(2)} (already allocated €${summary.allocated.toFixed(2)} on other YNAB goals).`,
            };
        }
        const now = new Date().toISOString();
        const newAlloc: YnabGoalAllocation = {
            id: crypto.randomUUID(),
            portfolioId,
            ynabGoalId,
            amount,
            ...(ticker ? { ticker } : {}),
            ...(group ? { group: true } : {}),
            ...(whole ? { whole: true } : {}),
            createdAt: now,
            updatedAt: now,
        };
        setYnabGoalAllocations(prev => [...prev, newAlloc]);
        return { ok: true as const };
    };

    const updateAllocation = (allocationId: string, input: { amount: number; ticker?: string; whole?: boolean; allowOverallocation?: boolean }) => {
        const { whole, allowOverallocation } = input;
        const amount = whole ? 0 : input.amount;
        const ticker = whole ? undefined : input.ticker;
        if (!whole && !(amount > 0)) return { ok: false as const, error: 'Amount must be greater than zero.' };
        const existing = ynabGoalAllocations.find(a => a.id === allocationId);
        if (!existing) return { ok: false as const, error: 'Allocation not found.' };
        const taken = whole && wholeTakenBy(existing, ynabGoalAllocations, ynabGoals, portfolios, existing.id);
        if (taken) return { ok: false as const, error: `"${taken.name}" already takes the whole of it.` };
        const summary = getPortfolioAllocationSummary(existing.portfolioId, existing.group);
        const availableForUpdate = summary.available + existing.amount;
        const isRowTarget = !!ticker && portfolios.find(p => p.id === existing.portfolioId)?.targetMode === 'amount';
        if (!isRowTarget && amount > availableForUpdate && !allowOverallocation) {
            return {
                ok: false as const,
                error: `Available: €${availableForUpdate.toFixed(2)} of €${summary.currentValue.toFixed(2)}.`,
            };
        }
        const now = new Date().toISOString();
        setYnabGoalAllocations(prev => prev.map(a => {
            if (a.id !== allocationId) return a;
            const next: YnabGoalAllocation = { ...a, amount, updatedAt: now };
            if (ticker) next.ticker = ticker;
            else delete next.ticker;
            if (whole) next.whole = true;
            else delete next.whole;
            return next;
        }));
        return { ok: true as const };
    };

    const removeAllocation = (allocationId: string) => {
        setYnabGoalAllocations(prev => prev.filter(a => a.id !== allocationId));
    };

    // --- Virtual Bond CRUD + lifecycle ---

    const adjustYnabGoalCash = (deltas: Record<string, number>) => setYnabGoals(prev => prev.map(g => deltas[g.id]
        ? { ...g, cashCoverage: Math.max(0, Math.round(((g.cashCoverage || 0) + deltas[g.id]) * 100) / 100) } : g));

    const addVirtualBond = (bond: VirtualBond) => {
        setVirtualBonds(prev => [...prev, bond]);
    };

    const updateVirtualBond = (bond: VirtualBond) => {
        setVirtualBonds(prev => prev.map(vb => vb.id === bond.id ? bond : vb));
    };

    const deleteVirtualBond = (id: string) => {
        const vbTicker = getVirtualBondTicker(id);
        setTransactions(prev => prev.filter(t => t.ticker !== vbTicker));
        setPortfolios(prev => prev.map(p => {
            const allocs = p.allocations ? { ...p.allocations } : {};
            delete allocs[vbTicker];
            const amountTargets = { ...(p.amountTargets || {}) };
            delete amountTargets[vbTicker];
            return { ...p, allocations: allocs, amountTargets };
        }));
        // Goals it covered fall back to covering their portfolio as a whole.
        setYnabGoalAllocations(prev => prev.map(a => {
            if (a.ticker !== vbTicker) return a;
            const next = { ...a };
            delete next.ticker;
            return next;
        }));
        setVirtualBonds(prev => prev.filter(vb => vb.id !== id));
    };

    const parkVirtualBond = (id: string, amount: number, brokerId?: string, portfolioId?: string) => {
        const vbTicker = getVirtualBondTicker(id);
        addTransaction({
            id: crypto.randomUUID(),
            ticker: vbTicker,
            amount,
            price: 1,
            date: new Date().toISOString().split('T')[0],
            direction: 'Buy',
            portfolioId,
            brokerId,
        });
    };

    const setAssetMaturities = (dates: Record<string, string>) => {
        const entries = Object.entries(dates).filter(([, d]) => /^\d{4}-\d{2}-\d{2}$/.test(d));
        if (entries.length === 0) return;
        setAssetSettings(prev => {
            const byTicker = new Map(entries.map(([t, d]) => [t.toUpperCase(), d]));
            const next = prev.map(t => {
                const d = byTicker.get(t.ticker.toUpperCase());
                if (!d) return t;
                byTicker.delete(t.ticker.toUpperCase());
                return t.maturityDate === d ? t : { ...t, maturityDate: d };
            });
            byTicker.forEach((d, ticker) => next.push({ ticker, source: 'MOT', assetClass: 'Bond', maturityDate: d }));
            return next;
        });
    };

    const concretizeVirtualBond = (id: string, fill: {
        isin: string; quantity: number; price: number;
        brokerId?: string; portfolioId?: string;
        source?: PriceSource; label?: string; maturityDate?: string;
    }) => {
        const vbTicker = getVirtualBondTicker(id);
        const vb = virtualBonds.find(b => b.id === id);
        if (!vb) return;

        const monthsToMaturity = Math.max(0,
            (new Date(fill.maturityDate ?? vb.targetMaturityDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24 * 30)
        );
        const subClass: AssetSubClass = monthsToMaturity <= 24 ? 'Short' : monthsToMaturity <= 84 ? 'Medium' : 'Long';

        updateAssetSettings(
            fill.isin.toUpperCase(),
            fill.source || 'MOT',
            fill.label || vb.label,
            'Bond',
            subClass
        );

        if (fill.maturityDate) setAssetMaturities({ [fill.isin.toUpperCase()]: fill.maturityDate });

        addTransaction({
            id: crypto.randomUUID(),
            ticker: fill.isin.toUpperCase(),
            amount: fill.quantity,
            price: fill.price,
            date: new Date().toISOString().split('T')[0],
            direction: 'Buy',
            portfolioId: fill.portfolioId,
            brokerId: fill.brokerId,
        });

        setTransactions(prev => prev.filter(t => t.ticker !== vbTicker));

        setPortfolios(prev => prev.map(p => {
            const allocs = p.allocations ? { ...p.allocations } : {};
            if (vbTicker in allocs) {
                const pct = allocs[vbTicker];
                delete allocs[vbTicker];
                allocs[fill.isin.toUpperCase()] = pct;
            }
            const amountTargets = { ...(p.amountTargets || {}) };
            if (vbTicker in amountTargets) {
                amountTargets[fill.isin.toUpperCase()] = amountTargets[vbTicker];
                delete amountTargets[vbTicker];
            }
            return { ...p, allocations: allocs, amountTargets };
        }));

        // The goals the placeholder covered now point at the real bond.
        setYnabGoalAllocations(prev => prev.map(a =>
            a.ticker === vbTicker ? { ...a, ticker: fill.isin.toUpperCase(), updatedAt: new Date().toISOString() } : a
        ));

        setVirtualBonds(prev => prev.map(vb2 =>
            vb2.id === id ? { ...vb2, resolvedIsin: fill.isin.toUpperCase(), resolvedAt: new Date().toISOString() } : vb2
        ));
    };

    const value = {
        transactions,
        targets: assetSettings, // Expose as targets for compatibility
        assetSettings,
        effectiveAssetSettings, // assetSettings + synthetic defs for unresolved virtual bonds
        assets,
        summary,
        macroAllocations,
        goalAllocations,
        addTransaction,
        updateTransaction,
        updateTransactionsBulk,
        deleteTransaction,
        updateTarget,
        updateAssetSettings,
        updatePortfolioAllocation,
        setPortfolioTargetMode,
        updatePortfolioAmountTarget,
        upsertAllocationGroup,
        deleteAllocationGroup,
        updateMacroAllocation,
        updateGoalAllocation,
        refreshPrices,
        priceHistory,
        refreshHistory,
        brokerCashHistory,
        brokerCashSources,
        refreshBrokerCashHistory,
        importPriceHistory,
        privateTierKey,
        setPrivateTierKey,
        resetPortfolio,
        loadMockData,
        marketData: effectiveMarketData,
        portfolios,
        addPortfolio,
        updatePortfolio,
        deletePortfolio,
        assetAllocationSettings,
        brokers,
        addBroker,
        updateBroker,
        syncLinkedBrokerMinimums,
        deleteBroker,
        goals,
        addGoal,
        updateGoal,
        deleteGoal,
        updatePortfolioTarget,
        updateLiquidityTarget,
        resetAssetAllocationSettings,
        importData,
        getBackupData: currentBackupData,
        updateMarketData,
        addTransactionsBulk,
        adjustBrokerLiquidity,
        aggregateExcludedTickers,
        setAggregateExcludedTickers,
        goalModeTargets,
        goalFlowPortfolioStates,
        setGoalFlowPortfolioStates,
        setGoalModeTargets,
        azureConfig,
        setAzureConfig,
        syncToAzure,
        restoreFromAzure,
        azureSyncing,
        ynabConfig,
        setYnabConfig,
        ynabCategories,
        ynabMappings,
        ynabListBudgets: handleYnabListBudgets,
        syncYnabBudget,
        setYnabMapping,
        setYnabMappingSource,
        setYnabMappingEmergency,
        ensureCategoryGoal,
        setCategoryGoalTarget,
        setYnabGoalCycle,
        ynabFundingSettings,
        setYnabFundingSettings,
        registerYnabFundingOrders,
        disconnectYnab,
        ynabSyncing,
        ynabAccountMappings,
        setYnabAccountMapping,
        ynabTrackingConfig,
        setYnabTrackingBrokerSource,
        setYnabTrackingDestinationAccount,
        setYnabTrackingBrokerInclusion,
        setYnabWriteGuardBudget,
        setYnabWriteGuardAccounts,
        ynabWriteLog,
        ynabGoalQuotes,
        ynabMigratedBrokerIds,
        executeYnabMigration,
        executeYnabReassignment,
        executeYnabRevaluation,
        releaseYnabOrphanShares,
        rollbackYnabWrite,
        readCapexNotes,
        writeCapexNotes,
        operations,
        recordOperation,
        relocationQueue,
        setRelocationQueue,
        consumePortfolioCash,
        ynabWriting,
        refreshYnabBudgets,
        listYnabAccounts,
        prepareBrokerLiquiditySync,
        applyBrokerLiquiditySync,
        brokerLiquiditySyncing,
        ynabGoals,
        ynabGoalAllocations: memberGoalAllocations,
        listYnabCategoryGroups,
        setYnabGoalsGroup,
        prepareYnabGoalsSync,
        applyYnabGoalsSync,
        deleteYnabGoal,
        addAllocation,
        updateAllocation,
        removeAllocation,
        getPortfolioAllocationSummary,
        getYnabGoalAllocations,
        ynabGoalsSyncing,
        plannedForecastExpenses: storedPlannedForecastExpenses,
        setPlannedForecastExpenses: setStoredPlannedForecastExpenses,
        restorePlannedForecastExpenses,
        people,
        addPerson,
        renamePerson,
        deletePerson,
        assetScope,
        setAssetScope,
        homeChartMode,
        setHomeChartMode,
        hasScopeFlaggedBrokers,
        scopedTransactions,
        scopedBrokers,
        scopedAssets,
        scopedSummary,
        ynabSummaryBudgetId,
        setYnabSummaryBudget,
        ynabSpendingHistory,
        ynabSpendingHistoryByBudget,
        ynabSpendingLastSyncAt,
        ynabMacroMappings,
        ynabBudgetOwners,
        setYnabBudgetOwner,
        syncYnabSpending,
        setYnabGroupMacro,
        setYnabCategoryMacro,
        setYnabCategoryLinkedBudget,
        setYnabCategoryLinkedCategory,
        setYnabGroupDecision,
        setYnabCategoryDecision,
        ynabSpendingSyncing,
        freeCommissionPeriods,
        setFreeCommissionPeriods,
        virtualBonds,
        addVirtualBond,
        updateVirtualBond,
        deleteVirtualBond,
        parkVirtualBond,
        concretizeVirtualBond,
        setAssetMaturities,
        adjustYnabGoalCash,
        pacPlans,
        pacExecutions,
        securityBufferSettings,
        setSecurityBufferSettings,
        wealthPlanSettings,
        updateWealthPlan,
        saveToolGoal,
        linkToolGoal,
        markGoalPaid,
        reopenPaidGoal,
        addPacPlan,
        updatePacPlan,
        deletePacPlan,
        confirmPacInstalment,
        confirmPacPortfolioInstalment,
        skipPacInstalment,
        unskipPacInstalment,
        undoPacInstalment,
        backfillTickerHistory,
    };

    return (
        <PortfolioContext.Provider value={value}>
            {children}
            <PriceUpdateModal
                isOpen={isPriceModalOpen}
                onClose={() => setIsPriceModalOpen(false)}
                items={priceUpdateItems}
                isComplete={isUpdateComplete}
                isReconnecting={isReconnecting}
                title={priceModalTitle}
            />
        </PortfolioContext.Provider>
    );
};
