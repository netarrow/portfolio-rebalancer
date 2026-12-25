import React, { useEffect, useMemo, useState } from 'react';
import { usePortfolio } from '../../context/PortfolioContext';
import type { YnabCategoryGroupSummary, YnabGoalAllocation } from '../../types';
import { isVirtualBondTicker, getVirtualBondId } from '../../types';
import { pinnedAllocationCoverage } from '../../utils/goalAllocationCoverage';
import GoalSetupModal from './GoalSetupModal';
import CapexBondModal from './CapexBondModal';
import { capexBondMatch, capexBondPortfolioIds, type CapexBondMatch } from '../../utils/capexBondMatch';
import { suggestReassignments } from '../../utils/ynabWriteBack';
import { useTrackingPlan } from '../YnabTracking/useTrackingPlan';
import CapexSyncModal from '../YnabTracking/CapexSyncModal';
import CapexNotesModal from './CapexNotesModal';
import { capexNotesOutOfDate, wantsInvestedTag } from '../../utils/ynabCapexNotes';
import { useCapexSync } from '../YnabImport/useCapexSync';
import { isToolGoal } from '../../utils/toolGoals';
import GoalEditor from '../WealthPlan/GoalEditor';
import { goalProximity, PROXIMITY_BANDS, type ProximityBand } from './goalProximity';
import { LEVEL_COLOR } from '../WealthPlan/shared';
import { buildGoalRow, formatCurrency, formatCurrencyExact } from './goalRows';
import { useMaturityLadder } from './useMaturityLadder';

// Investments shown inline in a row of the list; the rest are summed into "+N".
const MAX_WHERE_CHIPS = 2;

const formatShortDate = (iso: string) =>
    new Date(iso).toLocaleDateString('en-IE', { year: 'numeric', month: 'short' });

// The Goal Pyramid's colours: within the horizon is Security, beyond is Growth.
const BAND_COLOR: Record<ProximityBand, string> = {
    near: LEVEL_COLOR.security, far: LEVEL_COLOR.growth, undated: 'var(--text-muted)', closed: 'var(--text-muted)',
};

interface Props {
    /** Shown inside Expense Planning, which already carries the page title. */
    embedded?: boolean;
}

const YnabGoalsView: React.FC<Props> = ({ embedded }) => {
    const {
        ynabGoals,
        portfolios,
        ynabConfig,
        getYnabGoalAllocations,
        ynabGoalAllocations,
        transactions,
        effectiveAssetSettings,
        marketData,
        virtualBonds,
        listYnabCategoryGroups,
        setYnabGoalsGroup,
        wealthPlanSettings: { horizonYears },
        securityBufferSettings: { roles },
    } = usePortfolio();

    // The YNAB category group the planned capex are read from. Picked here,
    // next to the sync that reads it.
    const [capexGroups, setCapexGroups] = useState<YnabCategoryGroupSummary[]>([]);
    const [groupsLoading, setGroupsLoading] = useState(false);
    useEffect(() => {
        if (!ynabConfig) return;
        let cancelled = false;
        (async () => {
            setGroupsLoading(true);
            const res = await listYnabCategoryGroups();
            if (!cancelled && res.ok && res.groups) setCapexGroups(res.groups);
            if (!cancelled) setGroupsLoading(false);
        })();
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ynabConfig?.apiKey, ynabConfig?.budgetId]);

    // An allocation pinned to an asset of a goal-matching portfolio is a
    // target, not money set aside: what it actually covers is its share of
    // what the asset holds today (the asset's goals are funded pro rata).
    const pinnedCoverage = useMemo(() => pinnedAllocationCoverage({
        portfolios,
        transactions,
        assetSettings: effectiveAssetSettings,
        marketData,
        allocations: ynabGoalAllocations,
        goals: ynabGoals,
        virtualBonds,
    }), [portfolios, transactions, effectiveAssetSettings, marketData, ynabGoalAllocations, ynabGoals, virtualBonds]);

    const coveredBy = (a: YnabGoalAllocation) => pinnedCoverage.get(a.id) ?? a.amount;
    const isPinned = (a: YnabGoalAllocation) => pinnedCoverage.has(a.id);

    const allocationLabel = (a: YnabGoalAllocation) => {
        const portfolio = portfolios.find(p => p.id === a.portfolioId);
        let row: string | null = null;
        if (a.ticker) {
            const group = portfolio?.allocationGroups?.find(g => g.id === a.ticker);
            row = group ? group.label
                : isVirtualBondTicker(a.ticker) ? (virtualBonds.find(b => b.id === getVirtualBondId(a.ticker!))?.label || 'Virtual bond')
                : (effectiveAssetSettings.find(s => s.ticker.toUpperCase() === a.ticker!.toUpperCase())?.label || a.ticker);
        }
        return { portfolio: `${portfolio?.name || a.portfolioId}${a.group ? ' (group)' : ''}${a.whole ? ' · all of it' : ''}`, row };
    };

    const [setupGoalId, setSetupGoalId] = useState<string | null>(null);
    const [adding, setAdding] = useState(false);
    const addButton = <button type="button" className="btn btn-secondary" onClick={() => setAdding(true)} title="A goal with no YNAB category">+ Add</button>;
    const editor = adding && <GoalEditor onClose={() => setAdding(false)} />;
    const [bondGoalId, setBondGoalId] = useState<string | null>(null);
    const { ladder } = useMaturityLadder();
    // Tied to a specific bond, or to the portfolio as a whole (then a bond
    // maturing before the capex date is still to find).
    const bondRules = useMemo(() => ({ portfolioIds: capexBondPortfolioIds(portfolios, roles), horizonYears }), [portfolios, roles, horizonYears]);
    const bondMatchOf = (goalId: string): CapexBondMatch | null => {
        const g = ynabGoals.find(x => x.id === goalId);
        return g ? capexBondMatch(g, ynabGoalAllocations, effectiveAssetSettings, virtualBonds, ladder.goals.get(g.id), bondRules) : null;
    };
    const capexSync = useCapexSync();
    const groupPicker = ynabConfig && (
        <select
            className="form-select"
            value={ynabConfig.goalsGroupId || ''}
            onChange={e => {
                const group = capexGroups.find(g => g.id === e.target.value);
                if (group) setYnabGoalsGroup(group.id, group.name);
            }}
            disabled={groupsLoading || capexGroups.length === 0}
            aria-label="YNAB category group holding the planned capex"
            style={{ minWidth: 220, width: 'auto' }}
        >
            <option value="" disabled>
                {groupsLoading ? 'Loading groups…' : capexGroups.length === 0 ? 'No groups available' : '— YNAB category group —'}
            </option>
            {/* Keep the stored group visible while the list loads. */}
            {ynabConfig.goalsGroupId && !capexGroups.some(g => g.id === ynabConfig.goalsGroupId) && (
                <option value={ynabConfig.goalsGroupId}>{ynabConfig.goalsGroupName || ynabConfig.goalsGroupId}</option>
            )}
            {capexGroups.map(g => (
                <option key={g.id} value={g.id}>{g.name} ({g.categoryCount})</option>
            ))}
        </select>
    );
    const syncButton = (
        <button
            type="button"
            className="btn btn-primary"
            onClick={capexSync.prepare}
            disabled={!capexSync.canSync || capexSync.syncing}
            title={capexSync.canSync
                ? 'Re-read the planned capex categories from YNAB'
                : 'Pick the YNAB category group first'}
        >
            {capexSync.syncing ? 'Preparing…' : '↻ Sync from YNAB'}
        </button>
    );
    const currencyIso = ynabConfig?.currencyIso || 'EUR';

    // YNAB Writeback: when a remapping leaves the capex accounts out of line
    // with the allocations, the moves that fix it (accounts to create
    // included) are one confirmation away. Accounts are read only on demand.
    const tracking = useTrackingPlan(false);
    const writebackMoves = useMemo(() => suggestReassignments(tracking.plan), [tracking.plan]);
    const writebackByGoal = useMemo(() => {
        const out = new Map<string, number>();
        writebackMoves.forEach(m => [m.fromKey, m.toKey].forEach(k => {
            if (k.startsWith('goal:')) out.set(k.slice(5), (out.get(k.slice(5)) ?? 0) + m.amount);
        }));
        return out;
    }, [writebackMoves]);
    const writebackTotal = writebackMoves.reduce((s, m) => s + m.amount, 0);
    const [syncFocus, setSyncFocus] = useState<string | null | undefined>(undefined);
    const [notesOpen, setNotesOpen] = useState(false);
    const fmtExact = (v: number) => formatCurrencyExact(v, currencyIso);

    const rows = useMemo(() => {
        return [...ynabGoals]
            .sort((a, b) => {
                if (!!a.archived !== !!b.archived) return a.archived ? 1 : -1;
                return (a.targetDate ?? '9999').localeCompare(b.targetDate ?? '9999') || a.name.localeCompare(b.name);
            })
            .map(g => buildGoalRow(g, getYnabGoalAllocations(g.id), coveredBy));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ynabGoals, ynabGoalAllocations, pinnedCoverage]);

    // Nearest first, split at the horizon.
    const sections = useMemo(() => {
        const now = new Date();
        const years = `${horizonYears} year${horizonYears === 1 ? '' : 's'}`;
        const title: Record<ProximityBand, string> = { near: `Within ${years}`, far: `Beyond ${years}`, undated: 'No date', closed: 'Paid or archived' };
        const placed = rows.map(row => ({ row, when: goalProximity(row.goal, now, horizonYears) }));
        return PROXIMITY_BANDS.map(band => {
            const items = placed.filter(i => i.when.band === band);
            return {
                band, title: title[band], items,
                target: items.reduce((s, i) => s + i.row.target, 0),
                gap: items.reduce((s, i) => s + i.row.gap, 0),
            };
        }).filter(s => s.items.length > 0);
    }, [rows, horizonYears]);

    const unlinked = rows.filter(r => isToolGoal(r.goal) && !r.goal.archived);

    // Targets set in the tool that the YNAB notes do not carry yet, and names
    // whose "[Invested]" postfix no longer says how the capex is held.
    const tagOf = useMemo(() => {
        const wants = new Map(rows.map(r => [r.goal.id, wantsInvestedTag(r)]));
        return (goalId: string) => wants.get(goalId) ?? false;
    }, [rows]);
    const notesOutOfDate = useMemo(() => capexNotesOutOfDate(ynabGoals, tagOf), [ynabGoals, tagOf]);

    const totals = useMemo(() => {
        const active = rows.filter(r => !r.goal.archived);
        const target = active.reduce((s, r) => s + r.target, 0);
        const cash = active.reduce((s, r) => s + r.cash, 0);
        const invested = active.reduce((s, r) => s + r.invested, 0);
        // Coverage counts each goal up to its own target, so a goal ahead of
        // plan does not hide another one behind it.
        const coveredOfTargets = active.reduce((s, r) => s + (r.target > 0 ? Math.min(r.covered, r.target) : 0), 0);
        return { count: active.length, target, cash, invested, pct: target > 0 ? (coveredOfTargets / target) * 100 : 0 };
    }, [rows]);

    const setupRow = setupGoalId ? rows.find(r => r.goal.id === setupGoalId) ?? null : null;

    // Goals created in the tool need no YNAB.
    if (!ynabConfig && ynabGoals.length === 0) {
        return (
            <div style={{ maxWidth: 720, margin: '2rem auto', padding: '2rem', backgroundColor: 'var(--bg-card)', borderRadius: 'var(--radius-lg)', textAlign: 'center' }}>
                <h2 style={{ marginBottom: '1rem' }}>YNAB not configured</h2>
                <p style={{ color: 'var(--text-secondary)' }}>
                    Configure YNAB to sync your planned capex, or add a goal here.
                </p>
                <div style={{ marginTop: '1rem' }}>{editor || addButton}</div>
            </div>
        );
    }

    if (ynabGoals.length === 0) {
        return (
            <div style={{ maxWidth: 720, margin: '2rem auto', padding: '2rem', backgroundColor: 'var(--bg-card)', borderRadius: 'var(--radius-lg)', textAlign: 'center' }}>
                <h2 style={{ marginBottom: '1rem' }}>No planned capex synced yet</h2>
                <p style={{ color: 'var(--text-secondary)', marginBottom: '1rem' }}>
                    Pick the YNAB category group that holds your planned capex, then sync it.
                </p>
                <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'center', flexWrap: 'wrap' }}>
                    {groupPicker}
                    {syncButton}
                    {addButton}
                </div>
                {editor}
                {capexSync.modal}
            </div>
        );
    }

    return (
        <div className="ynab-goals-page">
            <header className="ynab-goals-header">
                <div>
                    {!embedded && <h2 className="ynab-goals-title">Planned Capex</h2>}
                    <div className="ynab-goals-subtitle">
                        {ynabConfig?.goalsGroupName && <>Group <strong>{ynabConfig.goalsGroupName}</strong></>}
                        {ynabConfig?.lastGoalsSyncAt && (
                            <> <span className="dot-sep">·</span> Last sync {new Date(ynabConfig.lastGoalsSyncAt).toLocaleString('en-IE')}</>
                        )}
                    </div>
                </div>
                <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    {ynabConfig && <>{groupPicker}{syncButton}</>}
                    {addButton}
                </div>
            </header>
            {editor}
            {capexSync.modal}

            <div className="ygl-totals">
                <div className="ygl-total">
                    <span className="ygl-total-label">Capex</span>
                    <span className="ygl-total-value">{totals.count}</span>
                </div>
                <div className="ygl-total">
                    <span className="ygl-total-label">Targets</span>
                    <span className="ygl-total-value">{formatCurrency(totals.target, currencyIso)}</span>
                </div>
                <div className="ygl-total">
                    <span className="ygl-total-label"><i className="goal-dot goal-dot-cash" /> Cash (YNAB)</span>
                    <span className="ygl-total-value">{formatCurrency(totals.cash, currencyIso)}</span>
                </div>
                <div className="ygl-total">
                    <span className="ygl-total-label"><i className="goal-dot goal-dot-invest" /> Invested</span>
                    <span className="ygl-total-value">{formatCurrency(totals.invested, currencyIso)}</span>
                </div>
                <div className="ygl-total">
                    <span className="ygl-total-label">Covered</span>
                    <span className="ygl-total-value">{totals.pct.toFixed(0)}%</span>
                </div>
            </div>

            {writebackMoves.length > 0 && (
                <div className="ygl-writeback">
                    <span>
                        <strong>YNAB Writeback out of date</strong> · the capex allocations ask for {writebackMoves.length} move{writebackMoves.length === 1 ? '' : 's'} ({formatCurrency(writebackTotal, currencyIso)}) between the accounts by purpose
                    </span>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => setSyncFocus(null)}>Update YNAB…</button>
                </div>
            )}

            {notesOutOfDate.length > 0 && ynabConfig?.goalsGroupId && (
                <div className="ygl-writeback">
                    <span>
                        <strong>YNAB capex categories out of date</strong> · {notesOutOfDate.length} capex categor{notesOutOfDate.length === 1 ? 'y' : 'ies'} to update in YNAB: the [PRB] target line in the note, or the [Invested] postfix on the name
                    </span>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => setNotesOpen(true)}>Update YNAB…</button>
                </div>
            )}

            {ynabConfig && unlinked.length > 0 && (
                <div className="ygl-writeback">
                    <span>
                        <strong>{unlinked.length} goal{unlinked.length === 1 ? '' : 's'} not linked to YNAB</strong> · {unlinked.map(r => r.goal.name).join(', ')}: no sync and no writeback until linked to a category
                    </span>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => setSetupGoalId(unlinked[0].goal.id)}>Link…</button>
                </div>
            )}

            <div className="ygl-list">
                <div className="ygl-head" aria-hidden>
                    <span>Capex</span>
                    <span className="ygl-num">Cash (YNAB)</span>
                    <span className="ygl-num">Invested</span>
                    <span>Where</span>
                    <span>Progress · bond</span>
                    <span />
                </div>

                {sections.map(section => (
                    <section key={section.band} className="ygl-section" style={{ '--band': BAND_COLOR[section.band] } as React.CSSProperties} aria-label={section.title}>
                        <div className="ygl-section-head">
                            <span><i className="goal-dot" style={{ background: 'var(--band)' }} /><strong>{section.title}</strong> · {section.items.length} capex</span>
                            {section.band !== 'closed' && (
                                <span className="ygl-section-sum">
                                    {formatCurrency(section.target, currencyIso)}
                                    {section.gap > 0.5 && <> · <span className="ygl-gap">{formatCurrency(section.gap, currencyIso)} to go</span></>}
                                </span>
                            )}
                        </div>
                        <div role="list">
                    {section.items.map(({ row: r, when }) => {
                        const g = r.goal;
                        const chips = r.allocations.slice(0, MAX_WHERE_CHIPS);
                        const hidden = r.allocations.slice(MAX_WHERE_CHIPS);
                        const openSetup = () => setSetupGoalId(g.id);
                        return (
                            <div
                                key={g.id}
                                role="listitem"
                                className={`ygl-row${g.archived ? ' ygl-row-archived' : ''}`}
                                style={{ '--near': `${when.strength}%` } as React.CSSProperties}
                                onClick={openSetup}
                            >
                                <div className="ygl-cell ygl-name">
                                    <span className="ygl-name-text" title={g.name}>{g.name}</span>
                                    <span className="ygl-name-sub">
                                        {g.targetAmount != null && <>{formatCurrency(g.targetAmount, currencyIso)}</>}
                                        {g.targetAmount != null && g.targetDate && <span className="dot-sep">·</span>}
                                        {g.targetDate && <>{formatShortDate(g.targetDate)}</>}
                                        {when.text && <span className={`ygl-when${when.overdue ? ' is-overdue' : ''}`}>{when.text}</span>}
                                        {isToolGoal(g) && !g.archived && (ynabConfig
                                            ? <span className="badge badge-warn" title="Created in the app, no YNAB category yet: open its Setup to link it">not linked</span>
                                            : <span className="badge badge-info" title="Created in the app">in app</span>)}
                                        {g.paidAt ? <span className="badge badge-info">paid {formatShortDate(g.paidAt)}</span> : g.archived && <span className="badge badge-warn">archived</span>}
                                        {writebackByGoal.has(g.id) && (
                                            <button
                                                type="button"
                                                className="ygl-wb-chip"
                                                onClick={e => { e.stopPropagation(); setSyncFocus(g.id); }}
                                                title="Its YNAB account does not hold what its allocations ask: update the Writeback"
                                            >
                                                YNAB ⇄ {formatCurrency(writebackByGoal.get(g.id)!, currencyIso)}
                                            </button>
                                        )}
                                        {g.goalType && g.goalType !== 'MF' && (
                                            <span className="ygl-flag" title={`YNAB goal type is ${g.goalType}: switch to MF to avoid underfunded warnings`}>⚠</span>
                                        )}
                                    </span>
                                </div>

                                <div className="ygl-cell ygl-num ygl-cash">
                                    <span className="ygl-mlabel"><i className="goal-dot goal-dot-cash" /> Cash</span>
                                    {formatCurrencyExact(r.cash, currencyIso)}
                                </div>

                                <div className="ygl-cell ygl-num ygl-invested">
                                    <span className="ygl-mlabel"><i className="goal-dot goal-dot-invest" /> Invested</span>
                                    {r.invested > 0 ? formatCurrencyExact(r.invested, currencyIso) : <span className="ygl-muted">—</span>}
                                </div>

                                <div className="ygl-cell ygl-where">
                                    {r.allocations.length === 0 ? (
                                        <span className="ygl-muted">Not invested</span>
                                    ) : (
                                        <>
                                            {chips.map(a => {
                                                const label = allocationLabel(a);
                                                const text = label.row ? `${label.portfolio} › ${label.row}` : label.portfolio;
                                                return (
                                                    <span key={a.id} className="ygl-chip" title={`${text}: ${formatCurrencyExact(coveredBy(a), currencyIso)}`}>
                                                        {text}
                                                    </span>
                                                );
                                            })}
                                            {hidden.length > 0 && (
                                                <span
                                                    className="ygl-chip ygl-chip-more"
                                                    title={hidden.map(a => {
                                                        const label = allocationLabel(a);
                                                        return `${label.row ? `${label.portfolio} › ${label.row}` : label.portfolio}: ${formatCurrencyExact(coveredBy(a), currencyIso)}`;
                                                    }).join('\n')}
                                                >+{hidden.length}</span>
                                            )}
                                        </>
                                    )}
                                </div>

                                <div className="ygl-cell ygl-progress">
                                    {r.target > 0 ? (
                                        <>
                                            <div className="ygl-progress-top">
                                                <span className="ygl-pct">{r.progressPct.toFixed(0)}%</span>
                                                <span className={r.gap > 0 ? 'ygl-gap' : 'ygl-done'}>
                                                    {r.gap > 0 ? `${formatCurrency(r.gap, currencyIso)} to go` : 'reached'}
                                                </span>
                                            </div>
                                            <div className="goal-bar" title={`Cash ${formatCurrencyExact(r.cash, currencyIso)} · Invested ${formatCurrencyExact(r.invested, currencyIso)}`}>
                                                <div className="goal-bar-cash" style={{ width: `${r.cashSegment}%` }} />
                                                <div className="goal-bar-invest" style={{ width: `${r.investSegment}%` }} />
                                            </div>
                                            <BondMatchLine m={bondMatchOf(g.id)} iso={currencyIso} onSearch={() => setBondGoalId(g.id)} />
                                        </>
                                    ) : (
                                        <span className="ygl-muted">No target</span>
                                    )}
                                </div>

                                <div className="ygl-cell ygl-action">
                                    {!g.archived && (
                                        <button
                                            type="button"
                                            className="ygl-setup ygl-bond"
                                            onClick={e => { e.stopPropagation(); setBondGoalId(g.id); }}
                                            aria-label={`Find a bond for ${g.name}`}
                                            title={g.targetDate ? `Find a bond maturing before ${g.targetDate}` : 'Set a target date to look for a bond'}
                                        >
                                            <span aria-hidden>🔎</span><span className="ygl-setup-text">Bond</span>
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        className="ygl-setup"
                                        onClick={e => { e.stopPropagation(); openSetup(); }}
                                        aria-label={`Open setup of ${g.name}`}
                                        title="Capex setup"
                                    >
                                        <span aria-hidden>⚙</span><span className="ygl-setup-text">Setup</span>
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                        </div>
                    </section>
                ))}
            </div>

            {notesOpen && <CapexNotesModal tagOf={tagOf} onClose={() => setNotesOpen(false)} />}

            {syncFocus !== undefined && (
                <CapexSyncModal
                    plan={tracking.plan}
                    accounts={tracking.accounts}
                    loadAccounts={tracking.loadAccounts}
                    format={fmtExact}
                    focusGoalId={syncFocus ?? undefined}
                    onClose={() => setSyncFocus(undefined)}
                />
            )}

            {bondGoalId && (() => {
                const br = rows.find(x => x.goal.id === bondGoalId);
                const m = bondMatchOf(bondGoalId);
                return br ? <CapexBondModal goal={br.goal} gap={m ? (m.toMatch > 0 ? m.toMatch : m.uncovered) : br.gap} plannedIncluded={!!m} currencyIso={currencyIso} onClose={() => setBondGoalId(null)} /> : null;
            })()}

            {setupRow && (
                <GoalSetupModal
                    row={setupRow}
                    currencyIso={currencyIso}
                    coveredBy={coveredBy}
                    isPinned={isPinned}
                    allocationLabel={allocationLabel}
                    onClose={() => setSetupGoalId(null)}
                />
            )}

            <style>{`
                .ynab-goals-page {
                    display: flex;
                    flex-direction: column;
                    gap: var(--space-6);
                }
                .ynab-goals-header {
                    display: flex;
                    align-items: flex-end;
                    justify-content: space-between;
                    gap: var(--space-4);
                    flex-wrap: wrap;
                }
                .ynab-goals-title {
                    margin: 0 0 var(--space-2);
                    font-size: 1.5rem;
                    letter-spacing: -0.01em;
                }
                .ynab-goals-subtitle {
                    font-size: 0.85rem;
                    color: var(--text-secondary);
                }
                .ynab-goals-subtitle strong { color: var(--text-primary); font-weight: 600; }
                .dot-sep { color: var(--text-muted); margin: 0 0.3rem; }

                /* ── Totals strip ── */
                .ygl-totals {
                    display: grid;
                    grid-template-columns: repeat(5, minmax(0, 1fr));
                    gap: var(--space-3);
                }
                .ygl-total {
                    background: var(--bg-card);
                    border-radius: var(--radius-lg);
                    padding: var(--space-3) var(--space-4);
                    display: flex;
                    flex-direction: column;
                    gap: var(--space-1);
                    min-width: 0;
                }
                .ygl-total-label {
                    font-size: 0.68rem;
                    text-transform: uppercase;
                    letter-spacing: 0.06em;
                    color: var(--text-muted);
                    font-weight: 500;
                    white-space: nowrap;
                }
                .ygl-total-value {
                    font-size: 1.1rem;
                    font-weight: 700;
                    font-variant-numeric: tabular-nums;
                }

                /* ── List: a table on desktop, stacked rows on a phone ── */
                .ygl-list {
                    background: var(--bg-card);
                    border-radius: var(--radius-lg);
                    overflow: hidden;
                }
                .ygl-head, .ygl-row {
                    display: grid;
                    grid-template-columns:
                        minmax(180px, 2.2fr) minmax(100px, 1fr) minmax(100px, 1fr)
                        minmax(160px, 2fr) minmax(150px, 1.6fr) 11rem;
                    align-items: center;
                    gap: var(--space-4);
                    padding: var(--space-3) var(--space-4);
                }
                .ygl-head {
                    font-size: 0.68rem;
                    text-transform: uppercase;
                    letter-spacing: 0.06em;
                    color: var(--text-muted);
                    font-weight: 600;
                    border-bottom: 1px solid var(--bg-surface);
                }
                .ygl-row {
                    border-bottom: 1px solid var(--bg-surface);
                    cursor: pointer;
                    transition: background 0.12s ease;
                }
                .ygl-section:last-child .ygl-row:last-child { border-bottom: none; }
                /* The closer the date, the stronger the colour of its section. */
                .ygl-row { --tone: color-mix(in srgb, var(--band) var(--near), transparent); box-shadow: inset 5px 0 0 var(--tone); }
                .ygl-section-head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--space-1) var(--space-3);
                    padding: var(--space-2) var(--space-4); font-size: 0.8rem; color: var(--text-secondary);
                    background: color-mix(in srgb, var(--band) 12%, transparent); border-bottom: 1px solid var(--bg-surface); }
                .ygl-section-head strong { color: var(--text-primary); }
                .ygl-section-sum { font-variant-numeric: tabular-nums; }
                .ygl-when { margin-left: 0.3rem; padding: 0.05rem 0.5rem; border-radius: 999px; font-weight: 600; color: var(--text-primary);
                    background: color-mix(in srgb, var(--tone) 45%, transparent); white-space: nowrap; }
                .ygl-when.is-overdue { background: color-mix(in srgb, var(--color-danger) 40%, transparent); }
                .ygl-row:hover { background: rgba(148, 163, 184, 0.06); }
                .ygl-row-archived { opacity: 0.55; }

                .ygl-cell { min-width: 0; font-size: 0.88rem; }
                .ygl-num { text-align: right; font-variant-numeric: tabular-nums; }
                .ygl-cash, .ygl-invested { font-weight: 600; }
                .ygl-muted { color: var(--text-muted); font-weight: 400; }
                .ygl-mlabel { display: none; }

                .ygl-name { display: flex; flex-direction: column; gap: 0.15rem; }
                .ygl-name-text {
                    font-weight: 600;
                    color: var(--text-primary);
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                }
                .ygl-name-sub {
                    font-size: 0.75rem;
                    color: var(--text-muted);
                    display: flex;
                    align-items: center;
                    flex-wrap: wrap;
                    gap: 0.2rem;
                    font-variant-numeric: tabular-nums;
                }
                .ygl-name-sub .badge { margin-left: 0.3rem; }
                .ygl-flag { color: var(--color-warning); margin-left: 0.3rem; }

                .ygl-where { display: flex; flex-wrap: wrap; gap: 0.3rem; padding-left: var(--space-3); }
                .ygl-head > span:nth-child(4) { padding-left: var(--space-3); }
                .ygl-bondline { margin-top: 0.3rem; font-size: 0.75rem; font-weight: 600; display: block; }
                .ygl-bondline.is-ok { color: #10b981; }
                .ygl-bondline.is-late { color: #f59e0b; }
                .ygl-bondline.is-planned { color: #8b5cf6; }
                button.ygl-bondline { background: color-mix(in srgb, var(--color-primary) 16%, transparent); color: var(--color-primary);
                    border: 1px solid color-mix(in srgb, var(--color-primary) 40%, transparent); border-radius: 999px; padding: 0.15rem 0.6rem; cursor: pointer; }
                .ygl-writeback { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--space-3); padding: var(--space-3) var(--space-4);
                    background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.35); border-radius: var(--radius-lg); font-size: 0.85rem; }
                .ygl-wb-chip { margin-left: 0.4rem; font: inherit; font-size: 0.72rem; font-weight: 600; color: #f59e0b; background: rgba(245, 158, 11, 0.12);
                    border: 1px solid rgba(245, 158, 11, 0.35); border-radius: 999px; padding: 0.05rem 0.5rem; cursor: pointer; }
                .ygl-action { display: flex; justify-content: flex-end; gap: 0.4rem; flex-wrap: wrap; }
                .ygl-chip {
                    font-size: 0.74rem;
                    background: var(--bg-surface);
                    color: var(--text-secondary);
                    padding: 0.15rem 0.5rem;
                    border-radius: 999px;
                    max-width: 100%;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                }
                .ygl-chip-more { color: var(--text-muted); }

                .ygl-progress { display: flex; flex-direction: column; gap: 0.3rem; }
                .ygl-progress-top {
                    display: flex;
                    align-items: baseline;
                    justify-content: space-between;
                    gap: var(--space-2);
                    font-variant-numeric: tabular-nums;
                }
                .ygl-pct { font-weight: 700; }
                .ygl-gap { font-size: 0.75rem; color: var(--color-warning); white-space: nowrap; }
                .ygl-done { font-size: 0.75rem; color: var(--color-success); }

                .goal-bar {
                    height: 6px;
                    background: var(--bg-surface);
                    border-radius: 999px;
                    overflow: hidden;
                    display: flex;
                }
                .goal-bar-lg { height: 10px; }
                .goal-bar-cash { background: var(--color-etf); height: 100%; }
                .goal-bar-invest { background: var(--color-success); height: 100%; }
                .goal-dot {
                    display: inline-block;
                    width: 8px;
                    height: 8px;
                    border-radius: 50%;
                    margin-right: 0.3rem;
                    vertical-align: middle;
                }
                .goal-dot-cash { background: var(--color-etf); }
                .goal-dot-invest { background: var(--color-success); }

                .ygl-setup {
                    background: var(--bg-surface);
                    border: 1px solid rgba(148, 163, 184, 0.2);
                    color: var(--text-primary);
                    border-radius: var(--radius-md);
                    padding: 0.35rem 0.7rem;
                    font-size: 0.8rem;
                    font-weight: 600;
                    cursor: pointer;
                    display: inline-flex;
                    align-items: center;
                    gap: 0.35rem;
                    white-space: nowrap;
                }
                .ygl-setup:hover { border-color: var(--color-primary); }

                .badge {
                    display: inline-flex;
                    align-items: center;
                    padding: 0.15rem 0.55rem;
                    border-radius: 999px;
                    font-size: 0.68rem;
                    font-weight: 600;
                    letter-spacing: 0.02em;
                    text-transform: uppercase;
                }
                .badge-ynab { background: rgba(59, 130, 246, 0.15); color: #60a5fa; }
                .badge-warn { background: rgba(245, 158, 11, 0.18); color: #fbbf24; }
                .badge-info { background: rgba(99, 102, 241, 0.18); color: #a5b4fc; }

                /* Mid widths: "Where" moves under the name instead of
                   squeezing every column. */
                @media (max-width: 1100px) and (min-width: 721px) {
                    .ygl-head, .ygl-row {
                        grid-template-columns: minmax(180px, 2fr) minmax(95px, 1fr) minmax(95px, 1fr) minmax(140px, 1.5fr) 11rem;
                    }
                    .ygl-head > span:nth-child(4) { display: none; }
                    .ygl-where { grid-column: 1 / 2; grid-row: 2; padding-left: 0; }
                }

                /* Phone: every goal is a compact block — name and setup on
                   top, the bar, then cash / invested side by side and where
                   the money sits. The whole block opens the setup. */
                @media (max-width: 720px) {
                    .ygl-totals { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-2); }
                    .ygl-total:first-child { display: none; }
                    .ygl-total { padding: var(--space-2) var(--space-3); }
                    .ygl-total-value { font-size: 1rem; }

                    .ygl-head { display: none; }
                    .ygl-row {
                        grid-template-columns: 1fr 1fr auto;
                        grid-template-areas:
                            "name name action"
                            "progress progress progress"
                            "cash invested invested"
                            "where where where";
                        gap: var(--space-2) var(--space-3);
                        padding: var(--space-3);
                    }
                    .ygl-name { grid-area: name; }
                    .ygl-action { grid-area: action; align-self: start; }
                    .ygl-progress { grid-area: progress; }
                    .ygl-cash { grid-area: cash; }
                    .ygl-invested { grid-area: invested; }
                    .ygl-where { grid-area: where; padding-left: 0; }
                    .ygl-name-text { white-space: normal; overflow-wrap: anywhere; }
                    .ygl-num { text-align: left; }
                    .ygl-cash, .ygl-invested { display: flex; flex-direction: column; gap: 0.1rem; }
                    .ygl-mlabel {
                        display: block;
                        font-size: 0.66rem;
                        text-transform: uppercase;
                        letter-spacing: 0.05em;
                        color: var(--text-muted);
                        font-weight: 500;
                    }
                    .ygl-setup { min-width: 44px; min-height: 44px; justify-content: center; padding: 0.35rem; }
                    .ygl-setup-text { display: none; }
                    .ygl-setup span[aria-hidden] { font-size: 1.1rem; }
                }
            `}</style>
        </div>
    );
};

/**
 * One line under a capex' progress: the bond it is tied to and when it
 * matures, or — allocated to a portfolio as a whole, or not at all — the
 * bond search still to do for what no bond covers.
 */
const BondMatchLine: React.FC<{ m: CapexBondMatch | null; iso: string; onSearch: () => void }> = ({ m, iso, onSearch }) => {
    if (!m) return null;
    const detail = m.bonds.map(b => `${formatCurrency(b.amount, iso)} on ${b.label}${b.maturityDate ? `, matures ${b.maturityDate}` : ''}${b.late ? ' (too late)' : ''}${b.planned ? ' (to buy)' : ''}`)
        .concat(m.generic > 0.5 ? [`${formatCurrency(m.generic, iso)} on the portfolio, no bond chosen`] : [])
        .concat(m.elsewhere > 0.5 ? [`${formatCurrency(m.elsewhere, iso)} on another portfolio, no bond needed`] : [])
        .join('\n');
    if (m.needsSearch) {
        return (
            <button type="button" className="ygl-bondline" title={detail || 'No bond chosen yet'} onClick={e => { e.stopPropagation(); onSearch(); }}>
                🔎 Bond search · {formatCurrency(m.toMatch, iso)}
            </button>
        );
    }
    if (m.bonds.length === 0) {
        // Allocated to a portfolio as a whole and paid in time by what it holds.
        if (m.generic > 0.5 && m.readyInTime > 0.5) return <span className="ygl-bondline is-ok" title={detail}>✓ paid in time by maturing bonds and cash in its portfolio</span>;
        return null;
    }
    const late = m.bonds.find(b => b.late);
    const planned = m.bonds.some(b => b.planned);
    const first = late ?? m.bonds[0];
    const text = late ? `⚠ ${late.label} matures ${late.maturityDate}, after the capex`
        : `${planned ? '◐' : '✓'} ${first.label}${first.maturityDate ? ` · matures ${first.maturityDate}` : ''}${m.bonds.length > 1 ? ` +${m.bonds.length - 1}` : ''}${planned ? ' · to buy' : ''}`;
    return <span className={`ygl-bondline ${late ? 'is-late' : planned ? 'is-planned' : 'is-ok'}`} title={detail}>{text}</span>;
};

export default YnabGoalsView;
