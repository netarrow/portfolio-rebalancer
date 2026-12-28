import { useEffect } from 'react';
import { usePortfolio } from '../context/PortfolioContext';

/**
 * Reads the brokers' past cash from YNAB when a linked one has none, or it is
 * from another day. Once per visit: a failure must not retry in a loop.
 */
export function useFreshBrokerCash() {
    const { ynabConfig, ynabAccountMappings, brokerCashHistory, refreshBrokerCashHistory } = usePortfolio();
    useEffect(() => {
        if (!ynabConfig?.apiKey) return;
        const today = new Date().toISOString().slice(0, 10);
        // Every linked broker, also those the scope chips hide right now.
        const stale = Object.keys(ynabAccountMappings).some(id => brokerCashHistory[id]?.fetchedAt.slice(0, 10) !== today);
        if (stale) void refreshBrokerCashHistory();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
}
