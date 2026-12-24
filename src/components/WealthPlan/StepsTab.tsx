import React, { useState } from 'react';
import type { WealthPlanSettings } from '../../types';
import { usePortfolio } from '../../context/PortfolioContext';
import {
    describeWealthOperation, WEALTH_LEVEL_LABEL, WEALTH_LEVELS, wealthMonthLabel, type WealthOperation,
} from '../../utils/wealthPyramid';
import type { WealthPyramidData } from './useWealthPyramid';
import type { WealthPlanTarget } from './WealthPlanView';
import { eur, LEVEL_COLOR } from './shared';

interface Props { data: WealthPyramidData; onOpenPyramid: () => void; onOpenGoals: () => void; onNavigate: (view: WealthPlanTarget) => void }

const StepsTab: React.FC<Props> = ({ data, onOpenPyramid, onOpenGoals, onNavigate }) => {
    const { pyramid, settings } = data;
    const { updateWealthPlan } = usePortfolio();
    const set = (patch: Partial<WealthPlanSettings>) => updateWealthPlan(prev => ({ ...prev, ...patch }));
    const unallocated = pyramid.free.growth;

    const action = (op: WealthOperation): { label: string; run: () => void } => {
        switch (op.kind) {
            case 'place': return { label: 'Place them', run: onOpenPyramid };
            case 'pac': return { label: 'Open PAC', run: () => onNavigate('pac') };
            case 'late': return { label: 'Open goals', run: onOpenGoals };
            default: return { label: 'Capital Allocation', run: () => onNavigate('fundRelocation') };
        }
    };

    return (
        <>
            <section className="wp-card">
                <h3>To do now</h3>
                <p className="wp-muted">What today's pyramid asks for. You run these on your accounts; the dates below count them as done.</p>
                {pyramid.operations.length === 0 ? <p className="wp-empty">✓ Nothing to move: you are on plan.</p> : (
                    <ul className="wp-ops">
                        {pyramid.operations.map(op => {
                            const d = describeWealthOperation(op);
                            const a = action(op);
                            return (
                                <li key={d.key}>
                                    <div><b>{d.title}</b><div className="wp-muted">{d.detail}</div></div>
                                    <button type="button" className="btn btn-sm btn-secondary" onClick={a.run}>{a.label}</button>
                                </li>
                            );
                        })}
                    </ul>
                )}
                <p className="wp-muted">Amounts are before taxes and commissions. The same list is in <button type="button" className="wp-link" onClick={() => onNavigate('operations')}>Operations</button> once the plan is in use.</p>
            </section>

            <section className="wp-card">
                <h3>Where the savings go, month by month</h3>
                <p className="wp-muted">One level at a time, from the bottom. When a level is full the money moves to the next.{' '}
                    {data.savingsFrom === 'expense-planning'
                        ? <>Savings of {eur(pyramid.monthlySavings)} a month from <button type="button" className="wp-link" onClick={() => onNavigate('summary')}>Expense Planning</button> (Savings from income, {data.savingsMonths}-month average{data.savingsOnGoals >= 1 && `, plus ${eur(data.savingsOnGoals)} set aside for goals and already spent on them`}).</>
                        : <>Savings of {eur(pyramid.monthlySavings)} a month: what the active <button type="button" className="wp-link" onClick={() => onNavigate('pac')}>PAC</button> invest. With the YNAB history in Expense Planning, its savings are used instead.</>}
                </p>
                {pyramid.phases.length === 0 ? <p className="wp-empty">No monthly savings to place yet.</p> : (
                    <ol className="wp-phases">
                        {pyramid.phases.map((p, i) => {
                            const into = pyramid.levels[p.level].holdings.find(h => h.kind === 'asset');
                            return (
                                <li key={p.from}>
                                    <span className="wp-phase-n">{i + 1}</span>
                                    <span className="wp-phase-when">{p.to === null ? `from ${wealthMonthLabel(p.from)}` : p.to === p.from ? wealthMonthLabel(p.from) : `${wealthMonthLabel(p.from)} → ${wealthMonthLabel(p.to)}`}</span>
                                    <span className="wp-phase-what">
                                        <b><i className="wp-dot" style={{ background: LEVEL_COLOR[p.level] }} />{WEALTH_LEVEL_LABEL[p.level]} · {p.goals.length > 0 ? p.goals.map(g => g.name).join(', ') : 'every goal is set aside'}</b>
                                        {p.cyclical && <span className="wp-muted">Of which {eur(p.cyclical.monthly)} a month for what comes back: {p.cyclical.names.join(', ')}</span>}
                                        {into && <span className="wp-muted">Largest holding on this level: {into.label}</span>}
                                    </span>
                                    <b className="wp-num">{eur(p.monthly)}/month</b>
                                </li>
                            );
                        })}
                    </ol>
                )}
                {pyramid.crossings.map(c => (
                    <p key={c.goalId} className="wp-muted">From {wealthMonthLabel(c.month)} what is set aside for {c.name} moves to Security: less than {settings.horizonYears} years to go.</p>
                ))}
                {unallocated >= 100 && <p className="wp-muted">{eur(unallocated)} on Growth is not tied to any goal.</p>}
            </section>

            <details className="wp-card">
                <summary>Horizon {settings.horizonYears} years · returns {WEALTH_LEVELS.map(l => `${WEALTH_LEVEL_LABEL[l]} ${settings.returns[l]}%`).join(', ')} <span className="wp-muted">change</span></summary>
                <div className="wp-assumptions">
                    <label>Security horizon (years)
                        <NumberField value={settings.horizonYears} min={1} onCommit={v => set({ horizonYears: v || 7 })} />
                    </label>
                    {WEALTH_LEVELS.map(l => (
                        <label key={l}>{WEALTH_LEVEL_LABEL[l]} return (% a year)
                            <NumberField value={settings.returns[l]} min={-50} onCommit={v => set({ returns: { ...settings.returns, [l]: v ?? 0 } })} />
                        </label>
                    ))}
                </div>
                <p className="wp-muted">YNAB does not know these. Returns are assumptions, not forecasts; targets are in today's euro, inflation is not added.</p>
            </details>
        </>
    );
};

/** Commits on blur or Enter, so a half-typed figure does not recompute the plan. */
const NumberField: React.FC<{ value: number | undefined; min?: number; onCommit: (v: number | undefined) => void }> = ({ value, min = 0, onCommit }) => {
    // null = not being typed in: the field shows the stored value.
    const [text, setText] = useState<string | null>(null);
    const commit = () => {
        if (text === null) return;
        const v = text.trim() === '' ? undefined : Number(text);
        setText(null);
        if (v !== undefined && (!Number.isFinite(v) || v < min)) return;
        if (v !== value) onCommit(v);
    };
    return (
        <input className="form-input" type="number" step="any" min={min} value={text ?? value ?? ''}
            onChange={e => setText(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') commit(); }} />
    );
};

export default StepsTab;
