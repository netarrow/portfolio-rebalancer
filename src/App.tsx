import { useState } from 'react';
import { PortfolioProvider } from './context/PortfolioContext';
import { SecurityProvider } from './context/SecurityContext';
import UnlockGate from './components/Security/UnlockGate';
import Layout from './components/Layout/Layout';

type View = 'home' | 'dashboard' | 'transactions' | 'settings' | 'portfolios' | 'brokers' | 'goals' | 'forecast' | 'stats' | 'performance' | 'disclaimer' | 'globalRebalancing' | 'summary' | 'pac' | 'fundRelocation' | 'operations' | 'ynabTracking' | 'ynabSettings' | 'wealthPlan';

import TransactionForm from './components/Transactions/TransactionForm';
import TransactionList from './components/Transactions/TransactionList';
import SummaryCards from './components/Dashboard/SummaryCards';
import AllocationCharts from './components/Dashboard/AllocationCharts';
import AllocationOverview from './components/Dashboard/AllocationOverview';
import BrokerPerformance from './components/Dashboard/BrokerPerformance';
import TargetSettings from './components/Settings/TargetSettings';
import PortfolioList from './components/Portfolios/PortfolioList';
import BrokerList from './components/Brokers/BrokerList';
import Disclaimer from './components/Disclaimer/Disclaimer';
import EmptyState from './components/Dashboard/EmptyState';
import { usePortfolio } from './context/PortfolioContext';

import GoalList from './components/Goals/GoalList';
import ForecastView from './components/Forecast/ForecastView';
import GlobalRebalancingView from './components/GlobalRebalancing/GlobalRebalancingView';
import YnabTrackingView from './components/YnabTracking/YnabTrackingView';
import ExpensePlanningView from './components/ExpensePlanning/ExpensePlanningView';
import PerformanceView from './components/Performance/PerformanceView';
import AssetScopeToggles from './components/Layout/AssetScopeToggles';
import PacView from './components/Pac/PacView';
import FundRelocationView from './components/FundRelocation/FundRelocationView';
import OperationsView from './components/Operations/OperationsView';
import WealthPlanView from './components/WealthPlan/WealthPlanView';
import HomeView from './components/Home/HomeView';
import BrokerMinLiquiditySync from './components/Brokers/BrokerMinLiquiditySync';

// Placeholders for views
const DashboardView = ({ onNavigateToDisclaimer }: { onNavigateToDisclaimer: () => void }) => {
  const { transactions } = usePortfolio();

  if (transactions.length === 0) {
    return <EmptyState onNavigateToDisclaimer={onNavigateToDisclaimer} />;
  }

  return (
    <div className="dashboard-container">
      <AssetScopeToggles style={{ marginBottom: '0.75rem' }} />
      <SummaryCards />
      <BrokerPerformance />
      <AllocationOverview />
    </div>
  );
};

const StatsView = () => (
  <div className="dashboard-container">
    <AssetScopeToggles style={{ marginBottom: '0.75rem' }} />
    <AllocationCharts />
  </div>
);

const TransactionsView = () => (
  <div className="transaction-container">
    <TransactionForm />
    <TransactionList />
  </div>
);

const SettingsView = () => (
  <div>
    <TargetSettings section="general" />
  </div>
);

const YnabSettingsView = () => (
  <div>
    <TargetSettings section="ynab" />
  </div>
);

const PortfoliosView = () => (
  <div>
    <PortfolioList />
  </div>
);

const BrokersView = () => (
  <div>
    <BrokerList />
  </div>
);

const GoalsView = () => (
  <div>
    <GoalList />
  </div>
);

const DisclaimerView = () => (
  <div>
    <Disclaimer />
  </div>
);

const GlobalRebalancingPage = () => (
  <div>
    <GlobalRebalancingView />
  </div>
);

function App() {
  const [currentView, setCurrentView] = useState<View>('home');

  const renderView = () => {
    switch (currentView) {
      case 'home': return <HomeView onNavigate={view => setCurrentView(view)} />;
      case 'dashboard': return <DashboardView onNavigateToDisclaimer={() => setCurrentView('disclaimer')} />;
      case 'transactions': return <TransactionsView />;
      case 'settings': return <SettingsView />;
      case 'ynabSettings': return <YnabSettingsView />;
      case 'portfolios': return <PortfoliosView />;
      case 'brokers': return <BrokersView />;
      case 'goals': return <GoalsView />;
      case 'ynabTracking': return <YnabTrackingView onNavigateToYnab={() => setCurrentView('ynabSettings')} onNavigateToSettings={() => setCurrentView('ynabSettings')} />;
      case 'summary': return <ExpensePlanningView onNavigateToSettings={() => setCurrentView('ynabSettings')} />;
      case 'forecast': return <ForecastView />;
      case 'stats': return <StatsView />;
      case 'fundRelocation': return <FundRelocationView />;
      case 'operations': return <OperationsView onNavigate={view => setCurrentView(view)} />;
      case 'performance': return <PerformanceView />;
      case 'disclaimer': return <DisclaimerView />;
      case 'globalRebalancing': return <GlobalRebalancingPage />;
      case 'wealthPlan': return <WealthPlanView onNavigate={view => setCurrentView(view)} />;
      case 'pac': return <PacView />;
      default: return <DashboardView onNavigateToDisclaimer={() => setCurrentView('disclaimer')} />;
    }
  };

  return (
    <SecurityProvider>
      <UnlockGate>
        <PortfolioProvider>
          <BrokerMinLiquiditySync />
          <Layout currentView={currentView} onNavigate={(view) => setCurrentView(view as View)}>
            {renderView()}
          </Layout>
        </PortfolioProvider>
      </UnlockGate>
    </SecurityProvider>
  );
}

export default App;
