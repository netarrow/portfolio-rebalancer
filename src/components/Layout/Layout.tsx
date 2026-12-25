import React from 'react';

type View = 'home' | 'dashboard' | 'transactions' | 'settings' | 'portfolios' | 'brokers' | 'goals' | 'forecast' | 'stats' | 'performance' | 'disclaimer' | 'globalRebalancing' | 'summary' | 'pac' | 'fundRelocation' | 'operations' | 'ynabTracking' | 'ynabSettings' | 'wealthPlan';

interface LayoutProps {
  currentView: View;
  onNavigate: (view: View) => void;
  children: React.ReactNode;
}

// Grouped by what the user is doing (see docs/ui-rework-plan.md): deciding
// what the money is for and the target strategy, planning spending and
// recurring investments, executing moves of money, analyzing the results, and
// the data everything else reads from.
const menuStructure = [
  { label: '🏠 Home', view: 'home' as const },
  {
    label: '🎯 Decide',
    items: [
      { label: '🔺 Buckets', view: 'goals' as const },
      { label: '📋 Portfolios', view: 'portfolios' as const },
    ],
  },
  {
    label: '🧭 Plan',
    items: [
      { label: '🗒️ Expense Planning', view: 'summary' as const },
      { label: '🧱 Goal Pyramid', view: 'wealthPlan' as const },
      { label: '📊 PAC', view: 'pac' as const },
    ],
  },
  {
    label: '⚡ Execute',
    items: [
      // Asset Allocation is hidden: Capital Allocation covers it (its per-row
      // targets still feed the Dashboard weights; the view stays reachable in code).
      { label: '✅ Operations', view: 'operations' as const },
      { label: '🔀 Capital Allocation', view: 'fundRelocation' as const },
    ],
  },
  {
    label: '🔍 Analyze',
    items: [
      { label: '📈 Stats', view: 'stats' as const },
      { label: '📉 Performance', view: 'performance' as const },
    ],
  },
  {
    label: '🧪 What-If',
    items: [
      { label: '🔮 Forecast', view: 'forecast' as const },
    ],
  },
  {
    label: '🗂️ Data',
    items: [
      { label: '💱 Transactions', view: 'transactions' as const },
      { label: '🏦 Brokers', view: 'brokers' as const },
    ],
  },
  // The full portfolio tables and rebalancing, one click away from the Home.
  { label: '📊 Dashboard', view: 'dashboard' as const },
  {
    label: '⚙️ Settings',
    items: [
      { label: '🛠️ General', view: 'settings' as const },
      { label: '🔗 YNAB Integration', view: 'ynabSettings' as const },
      { label: '🧾 YNAB Writeback', view: 'ynabTracking' as const },
    ],
  },
  { label: '⚠️ Disclaimer', view: 'disclaimer' as const },
];

// The menu bar needs ~1330px to show every entry. Below that it would scroll
// sideways and hide the last ones (phones in landscape, tablets), so the
// hamburger panel takes over. Keep in sync with the media queries below.
const DESKTOP_QUERY = '(min-width: 1366px)';

const Layout: React.FC<LayoutProps> = ({ currentView, onNavigate, children }) => {
  const [isMenuOpen, setIsMenuOpen] = React.useState(false);
  const [expandedMenus, setExpandedMenus] = React.useState<Record<string, boolean>>({});
  // Desktop floats the submenu over the page anchored to its toggle; mobile
  // keeps it in flow as an accordion. The two need different positioning (not
  // just different styling), so the breakpoint is tracked here as well as in CSS.
  const [isDesktop, setIsDesktop] = React.useState(() => window.matchMedia(DESKTOP_QUERY).matches);
  const [submenuAnchors, setSubmenuAnchors] = React.useState<Record<string, { left: number; top: number }>>({});
  const navRef = React.useRef<HTMLElement>(null);

  const closeSubmenus = () => setExpandedMenus({});

  React.useEffect(() => {
    const mq = window.matchMedia(DESKTOP_QUERY);
    const onChange = () => {
      setIsDesktop(mq.matches);
      // An anchor measured for one layout is meaningless in the other.
      closeSubmenus();
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const hasOpenSubmenu = Object.values(expandedMenus).some(Boolean);

  // The desktop dropdown is positioned from coordinates measured on open, so a
  // resize would leave it detached from its toggle. Also close it on Escape or
  // an outside click, as an overlay should.
  React.useEffect(() => {
    if (!isDesktop || !hasOpenSubmenu) return;
    const onResize = () => closeSubmenus();
    const onMouseDown = (e: MouseEvent) => {
      if (!navRef.current?.contains(e.target as Node)) closeSubmenus();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeSubmenus();
    };
    window.addEventListener('resize', onResize);
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', onResize);
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [isDesktop, hasOpenSubmenu]);

  const handleNavigate = (view: View) => {
    onNavigate(view);
    setIsMenuOpen(false);
    // Leaving a dropdown open would keep it floating over the view just opened.
    closeSubmenus();
  };

  // The panel opens with the current page's group expanded, so where you are
  // (and its sibling pages) is visible without hunting for it.
  const togglePanel = () => {
    if (!isMenuOpen) {
      const current = menuStructure.find(m => 'items' in m && m.items?.some(sub => sub.view === currentView));
      setExpandedMenus(current ? { [current.label]: true } : {});
    }
    setIsMenuOpen(!isMenuOpen);
  };

  const toggleMenu = (label: string, toggle: HTMLElement) => {
    const willOpen = !expandedMenus[label];
    if (isDesktop && willOpen) {
      const rect = toggle.getBoundingClientRect();
      setSubmenuAnchors(prev => ({ ...prev, [label]: { left: rect.left, top: rect.bottom + 4 } }));
    }
    // Desktop behaves like a menubar (one dropdown at a time); the mobile
    // accordion lets several groups stay expanded.
    setExpandedMenus(prev => (isDesktop ? { [label]: willOpen } : { ...prev, [label]: willOpen }));
  };

  return (
    <div className={`layout ${isMenuOpen ? 'menu-open' : ''}`.trim()}>
      <header className="navbar">
        <div className="navbar-header">
          <div className="navbar-brand">
            <h1>Portfolio Rebalancer</h1>
            <span className="app-version" title="Build version">v{__APP_VERSION__}</span>
          </div>
          <button 
            className="hamburger-btn" 
            onClick={togglePanel}
            aria-label="Toggle menu"
            aria-expanded={isMenuOpen}
          >
            <span className={`hamburger-icon ${isMenuOpen ? 'open' : ''}`}></span>
          </button>
        </div>
        <nav ref={navRef} className={`navbar-links ${isMenuOpen ? 'show' : ''}`}>
          {menuStructure.map((item, idx) => {
            if ('items' in item && item.items) {
              const anchor = submenuAnchors[item.label];
              return (
                <div key={idx} className="nav-group">
                  <button
                    className={`nav-group-toggle ${item.items.some(sub => sub.view === currentView) ? 'active' : ''}`}
                    onClick={e => toggleMenu(item.label, e.currentTarget)}
                    aria-expanded={!!expandedMenus[item.label]}
                  >
                    {item.label}
                    <span className={`toggle-icon ${expandedMenus[item.label] ? 'open' : ''}`}>›</span>
                  </button>
                  {expandedMenus[item.label] && (
                    <div
                      className="nav-submenu"
                      style={isDesktop && anchor ? { left: anchor.left, top: anchor.top } : undefined}
                    >
                      {item.items.map((subitem, subidx) => (
                        <button
                          key={subidx}
                          className={`nav-sublink ${currentView === subitem.view ? 'active' : ''}`}
                          onClick={() => handleNavigate(subitem.view)}
                        >
                          {subitem.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            }
            const link = item as { label: string; view: View };
            return (
              <button
                key={idx}
                className={`nav-link ${currentView === link.view ? 'active' : ''}`}
                onClick={() => handleNavigate(link.view)}
              >
                {link.label}
              </button>
            );
          })}
        </nav>
      </header>
      <main className={`content ${currentView === 'transactions' || currentView === 'forecast' || currentView === 'globalRebalancing' || currentView === 'pac' ? 'full-width' : ''}`}>
        {children}
      </main>

      <style>{`
        .layout {
          min-height: 100vh;
          display: flex;
          flex-direction: column;
          padding-top: 72px;
        }

        .navbar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: var(--space-4) var(--space-8);
          background-color: var(--bg-surface);
          border-bottom: 1px solid var(--bg-card);
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          z-index: 1000;
        }

        .navbar-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-shrink: 0;
        }

        .navbar-brand {
          display: flex;
          align-items: flex-start;
          gap: var(--space-1);
        }

        .navbar-brand h1 {
          font-size: 1.25rem;
          font-weight: 600;
          white-space: nowrap;
          background: linear-gradient(to right, var(--color-primary), var(--color-accent));
          -webkit-background-clip: text;
          -webkit-text-fill-color: transparent;
        }

        .app-version {
          flex-shrink: 0;
          margin-top: 1px;
          padding: 1px 6px;
          border-radius: 999px;
          background-color: var(--bg-card);
          color: var(--text-muted);
          font-size: 0.65rem;
          font-weight: 600;
          line-height: 1.4;
          letter-spacing: 0.02em;
          white-space: nowrap;
        }

        .navbar-links {
          display: flex;
          gap: var(--space-4);
          width: auto;
          min-width: 0;
          overflow-x: auto;
          scrollbar-width: thin;
          /* Scroll shadows (background-attachment: local trick): the edge
             shadow only shows when links are clipped on that side, giving a
             scroll affordance even with overlay scrollbars. */
          background:
            linear-gradient(to right, var(--bg-surface) 30%, transparent),
            linear-gradient(to left, var(--bg-surface) 30%, transparent) 100% 0,
            radial-gradient(farthest-side at 0 50%, rgba(0, 0, 0, 0.45), transparent),
            radial-gradient(farthest-side at 100% 50%, rgba(0, 0, 0, 0.45), transparent) 100% 0;
          background-repeat: no-repeat;
          background-size: 40px 100%, 40px 100%, 14px 100%, 14px 100%;
          background-attachment: local, local, scroll, scroll;
        }

        .nav-link {
          background: transparent;
          border: none;
          color: var(--text-secondary);
          font-weight: 500;
          padding: var(--space-2) var(--space-4);
          border-radius: var(--radius-md);
          transition: all 0.2s;
          flex-shrink: 0;
          white-space: nowrap;
        }

        /* Mid desktop widths: tighten spacing so all links fit more often
           before falling back to horizontal scrolling. */
        @media (max-width: 1600px) {
          .navbar-links {
            gap: var(--space-1);
          }

          .nav-link {
            padding: var(--space-2) var(--space-2);
          }
        }

        .nav-link:hover {
          color: var(--text-primary);
          background-color: var(--bg-card);
        }

        .nav-link.active {
          color: var(--text-primary);
          background-color: var(--color-primary);
        }

        .nav-group {
          display: flex;
          flex-direction: column;
          flex-shrink: 0;
        }

        .nav-group-toggle {
          background: transparent;
          border: none;
          color: var(--text-secondary);
          font-weight: 500;
          padding: var(--space-2) var(--space-4);
          border-radius: var(--radius-md);
          transition: all 0.2s;
          flex-shrink: 0;
          white-space: nowrap;
          display: flex;
          align-items: center;
          gap: var(--space-2);
          cursor: pointer;
        }

        /* Same tightening as .nav-link, declared after the base rule so it wins. */
        @media (max-width: 1600px) {
          .nav-group-toggle {
            padding: var(--space-2) var(--space-2);
          }
        }

        .nav-group-toggle:hover {
          color: var(--text-primary);
          background-color: var(--bg-card);
        }

        /* The group holding the current page reads as active, since its
           sublink is only visible while the dropdown is open. */
        .nav-group-toggle.active {
          color: var(--text-primary);
          background-color: var(--color-primary);
        }

        .toggle-icon {
          display: inline-block;
          transition: transform 0.2s;
          font-size: 1.25rem;
          line-height: 1;
        }

        .toggle-icon.open {
          transform: rotate(90deg);
        }

        .nav-submenu {
          display: flex;
          flex-direction: column;
          gap: 0;
          background-color: rgba(255, 255, 255, 0.03);
          border-left: 2px solid var(--color-primary);
          margin-left: var(--space-2);
          padding-left: var(--space-2);
          animation: slideDown 0.2s ease-out;
        }

        /* Desktop: .navbar is fixed at the 72px .layout reserves, and
           .navbar-links scrolls horizontally (which makes it clip vertically
           too). So an in-flow submenu grows the navbar over the page content,
           and an absolute one gets clipped by that scroll container. Fixed
           positioning, anchored to coordinates measured from the toggle,
           escapes both. */
        @media (min-width: 1366px) {
          .nav-submenu {
            position: fixed;
            z-index: 1001;
            min-width: 180px;
            margin-left: 0;
            padding: var(--space-2);
            border-left: none;
            border: 1px solid var(--border-color);
            border-radius: var(--radius-md);
            background-color: var(--bg-surface);
            box-shadow: var(--shadow-lg);
          }
        }

        @keyframes slideDown {
          from {
            opacity: 0;
            transform: translateY(-8px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }

        .nav-sublink {
          background: transparent;
          border: none;
          color: var(--text-secondary);
          font-weight: 400;
          padding: var(--space-2) var(--space-3);
          border-radius: var(--radius-sm);
          transition: all 0.2s;
          text-align: left;
          white-space: nowrap;
          font-size: 0.9rem;
        }

        .nav-sublink:hover {
          color: var(--text-primary);
          background-color: var(--bg-card);
        }

        .nav-sublink.active {
          color: var(--text-primary);
          background-color: var(--color-primary);
          font-weight: 500;
        }

        .hamburger-btn {
          display: none;
          background: transparent;
          border: none;
          cursor: pointer;
          padding: var(--space-2);
        }

        .hamburger-icon {
          display: block;
          width: 24px;
          height: 2px;
          background-color: var(--text-primary);
          position: relative;
          transition: background-color 0.2s;
        }

        .hamburger-icon::before,
        .hamburger-icon::after {
          content: '';
          position: absolute;
          width: 24px;
          height: 2px;
          background-color: var(--text-primary);
          transition: transform 0.2s, top 0.2s;
        }

        .hamburger-icon::before {
          top: -8px;
        }

        .hamburger-icon::after {
          top: 8px;
        }

        .hamburger-icon.open {
          background-color: transparent;
        }

        .hamburger-icon.open::before {
          transform: rotate(45deg);
          top: 0;
        }

        .hamburger-icon.open::after {
          transform: rotate(-45deg);
          top: 0;
        }

        .content {
          flex: 1;
          padding: var(--space-6) var(--space-8);
          max-width: 1200px;
          margin: 0 auto;
          width: 100%;
        }

        .content.full-width {
            max-width: 100%;
            padding: var(--space-6) var(--space-4);
        }

        @media (max-width: 1365px) {
          .layout {
            padding-top: 64px;
          }

          .navbar {
            flex-direction: column;
            padding: var(--space-3) var(--space-4);
            align-items: flex-start;
          }
          
          .navbar-header {
            width: 100%;
          }

          /* The brand is nowrap, so on a 320px phone it pushed the whole
             navbar — and with it the page — into horizontal scrolling.
             Scaling it with the viewport keeps the title on one line without
             widening the header. */
          .navbar-brand {
            min-width: 0;
          }

          .navbar-brand h1 {
            font-size: clamp(0.95rem, 4.6vw, 1.25rem);
          }

          .hamburger-btn {
            display: block;
          }

          .navbar-links {
            display: none;
            flex-direction: column;
            width: 100%;
            margin-top: var(--space-3);
            gap: var(--space-1);
            overflow-x: hidden;
          }

          .nav-link {
            flex-shrink: 1;
            white-space: normal;
          }

          /* The open panel covers the whole screen: pinned to both edges
             rather than sized in vh, so the last entries never end up under
             a phone's address bar, and the page doesn't peek out below. */
          .layout.menu-open .navbar {
            bottom: 0;
          }

          body:has(.layout.menu-open) {
            overflow: hidden;
          }

          .navbar-links.show {
            display: flex;
            flex: 1;
            min-height: 0;
            padding-bottom: calc(var(--space-4) + env(safe-area-inset-bottom));
            overflow-y: auto;
            -webkit-overflow-scrolling: touch;
            overscroll-behavior: contain;
            /* Same scroll shadows as the desktop bar, on the vertical axis. */
            background:
              linear-gradient(to bottom, var(--bg-surface) 30%, transparent),
              linear-gradient(to top, var(--bg-surface) 30%, transparent) 0 100%,
              radial-gradient(farthest-side at 50% 0, rgba(0, 0, 0, 0.45), transparent),
              radial-gradient(farthest-side at 50% 100%, rgba(0, 0, 0, 0.45), transparent) 0 100%;
            background-repeat: no-repeat;
            background-size: 100% 40px, 100% 40px, 100% 14px, 100% 14px;
            background-attachment: local, local, scroll, scroll;
          }

          .nav-link {
            width: 100%;
            text-align: left;
            padding: var(--space-3) var(--space-4);
          }

          .nav-group {
            width: 100%;
          }

          .nav-group-toggle {
            width: 100%;
            justify-content: space-between;
            padding: var(--space-3) var(--space-4);
          }

          .nav-submenu {
            margin-left: 0;
            padding-left: var(--space-6);
            border-left: none;
            background: transparent;
          }

          .nav-sublink {
            width: 100%;
            padding: var(--space-2) var(--space-3);
          }

          /* A table wider than the screen scrolls inside the page. Left to
             widen the page itself, it also widened the fixed navbar, pushing
             the hamburger and the menu partly off screen. Full-width pages are
             left out: they scroll their own tables, and Transactions has a
             sticky bar that must follow the page scroll. */
          .content:not(.full-width) {
            overflow-x: auto;
          }
        }

        /* Room for two columns: a phone in landscape is short, so this keeps
           most of the menu in view. */
        @media (min-width: 640px) and (max-width: 1365px) {
          .navbar-links.show {
            display: grid;
            grid-template-columns: 1fr 1fr;
            align-content: start;
            column-gap: var(--space-4);
          }
        }

        @media (max-width: 768px) {
          .content {
            padding: var(--space-4);
          }
        }
      `}</style>
    </div>
  );
};

export default Layout;
