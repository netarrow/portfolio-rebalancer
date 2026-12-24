import React, { useState } from 'react';
import AssetScopeToggles from '../Layout/AssetScopeToggles';
import { WEALTH_LEVEL_LABEL, WEALTH_LEVELS } from '../../utils/wealthPyramid';
import { useWealthPyramid } from './useWealthPyramid';
import GoalsTab from './GoalsTab';
import PyramidTab from './PyramidTab';
import StepsTab from './StepsTab';
import { eur, LEVEL_COLOR } from './shared';
import './WealthPlan.css';

export type WealthPlanTarget = 'summary' | 'pac' | 'fundRelocation' | 'operations';
type Tab = 'goals' | 'pyramid' | 'steps';

const TABS: { id: Tab; label: string; hint: string }[] = [
    { id: 'goals', label: 'Goals', hint: 'What the money is for, and when' },
    { id: 'pyramid', label: 'Pyramid', hint: 'Which holding pays for what' },
    { id: 'steps', label: 'Stay on plan', hint: 'What to do now and every month' },
];

/**
 * Plan → Goal Pyramid: goals, the holdings that pay for them and the
 * operations that follow, in one place. The figures come from
 * utils/wealthPyramid; nothing here records a transaction.
 */
const WealthPlanView: React.FC<{ onNavigate: (view: WealthPlanTarget) => void }> = ({ onNavigate }) => {
    const [now] = useState(() => new Date());
    const [tab, setTab] = useState<Tab>('goals');
    const data = useWealthPyramid(now);
    const { pyramid } = data;

    return (
        <div className="wp">
            <header className="wp-head">
                <div>
                    <h2>Goal Pyramid</h2>
                    <p className="wp-muted">Your goals, the holdings that pay for them, and what to do to stay on plan.</p>
                </div>
                <AssetScopeToggles />
            </header>

            <div className="wp-summary">
                {WEALTH_LEVELS.map(l => {
                    const r = pyramid.levels[l];
                    return (
                        <div key={l}>
                            <span className="wp-label"><i className="wp-dot" style={{ background: LEVEL_COLOR[l] }} />{WEALTH_LEVEL_LABEL[l]}</span>
                            <b className="wp-value">{eur(r.value)}</b>
                            <span className="wp-muted">needs {eur(r.need)}{r.need > 0 && (r.missing > 0 ? ` · ${eur(r.missing)} missing` : ' · ✓ covered')}</span>
                        </div>
                    );
                })}
            </div>

            <div className="wp-tabs" role="tablist" aria-label="Goal Pyramid sections">
                {TABS.map(t => (
                    <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>
                        {t.label}<span>{t.hint}</span>
                    </button>
                ))}
            </div>

            {tab === 'goals' && <GoalsTab data={data} now={now} onOpenExpenses={() => onNavigate('summary')} />}
            {tab === 'pyramid' && <PyramidTab data={data} />}
            {tab === 'steps' && <StepsTab data={data} onOpenPyramid={() => setTab('pyramid')} onOpenGoals={() => setTab('goals')} onNavigate={onNavigate} />}
        </div>
    );
};

export default WealthPlanView;
