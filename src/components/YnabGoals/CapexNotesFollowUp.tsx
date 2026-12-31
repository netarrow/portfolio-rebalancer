import React, { useEffect, useState } from 'react';
import { usePortfolio } from '../../context/PortfolioContext';
import { checkYnabGuardBudget } from '../../utils/ynabWriteGuard';
import CapexNotesModal from './CapexNotesModal';
import { useCapexCoverage } from './useCapexCoverage';

/**
 * Right after a capex sync: the YNAB categories it leaves out of date, target
 * included, to review and write. Closes by itself when there are none, or when
 * writing to YNAB is not allowed in Settings.
 */
const CapexNotesFollowUp: React.FC<{ onClose: () => void }> = ({ onClose }) => {
    const { ynabConfig, ynabTrackingConfig } = usePortfolio();
    const { outOfDate } = useCapexCoverage();
    // Decided once: writing them must not close the result.
    const [needed] = useState(() => !!ynabConfig?.goalsGroupId && outOfDate.length > 0 && checkYnabGuardBudget(ynabTrackingConfig, ynabConfig.budgetId).ok);
    useEffect(() => {
        if (!needed) onClose();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [needed]);
    return needed ? <CapexNotesModal onClose={onClose} /> : null;
};

export default CapexNotesFollowUp;
