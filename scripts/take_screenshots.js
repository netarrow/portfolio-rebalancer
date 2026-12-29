/* eslint-disable */
// Walks every page of the running app on http://localhost:3002 and writes
// screenshots to ./screenshots/. Assumes the server is already running.
import puppeteer from 'puppeteer';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'screenshots');
const URL = process.env.APP_URL || 'http://localhost:3002';
const VIEW = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function shot(page, name) {
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  console.log('  ->', path.relative(ROOT, file));
}

async function fullShot(page, name) {
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  console.log('  ->', path.relative(ROOT, file));
}

// Navbar entries carry an emoji prefix, and most views live inside a dropdown
// group (Data / Plan / Execute / Analyze / Settings) that has to be opened first — so
// match on the emoji-stripped label and fall back to walking the groups.
/**
 * Fills a React-controlled field matched by the text of its <label>, so the
 * screenshots show forms in use rather than empty. Scoped to the topmost open
 * modal when there is one. `labelSource` is a case-insensitive regex source.
 */
async function fillField(page, labelSource, value) {
  const ok = await page.evaluate(
    (labelSource, value) => {
      const re = new RegExp(labelSource, 'i');
      const root = [...document.querySelectorAll('.modal-overlay')].pop() || document;
      const label = [...root.querySelectorAll('label')].find((l) => re.test(l.textContent || ''));
      if (!label) return false;
      const field =
        label.querySelector('input, select, textarea') ||
        label.parentElement?.querySelector('input, select, textarea');
      if (!field) return false;
      const proto =
        field instanceof HTMLSelectElement
          ? HTMLSelectElement
          : field instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement
            : HTMLInputElement;
      Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    },
    labelSource,
    value
  );
  if (!ok) console.warn(`  !! field not found: ${labelSource}`);
  await sleep(200);
  return ok;
}

async function navTo(page, label) {
  let clicked = await page.evaluate((label) => {
    const norm = (s) => (s || '').replace(/[^\p{L}\p{N} ]/gu, '').trim().toLowerCase();
    const link = [...document.querySelectorAll('.nav-link')].find(
      (a) => norm(a.textContent) === norm(label)
    );
    if (link) { link.click(); return true; }
    return false;
  }, label);
  if (!clicked) {
    const groupCount = await page.evaluate(
      () => document.querySelectorAll('.nav-group-toggle').length
    );
    for (let i = 0; i < groupCount && !clicked; i++) {
      await page.evaluate((i) => document.querySelectorAll('.nav-group-toggle')[i]?.click(), i);
      await sleep(250);
      clicked = await page.evaluate((label) => {
        const norm = (s) => (s || '').replace(/[^\p{L}\p{N} ]/gu, '').trim().toLowerCase();
        const sub = [...document.querySelectorAll('.nav-sublink')].find(
          (b) => norm(b.textContent) === norm(label)
        );
        if (sub) { sub.click(); return true; }
        return false;
      }, label);
      // Navigating closes the dropdown itself; otherwise close it by hand
      // so it does not float over the next screenshot.
      if (!clicked) {
        await page.evaluate((i) => document.querySelectorAll('.nav-group-toggle')[i]?.click(), i);
        await sleep(150);
      }
    }
  }
  if (!clicked) console.warn(`  !! nav entry not found: ${label}`);
  await sleep(900);
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(300);
}

async function loadMock(page) {
  await navTo(page, 'General');
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) =>
      b.textContent.includes('Load Mock Data')
    );
    if (btn) {
      btn.scrollIntoView();
      btn.click();
    }
  });
  await sleep(600);
  await page.evaluate(() => {
    const ok = document.querySelector('.swal2-confirm');
    if (ok) ok.click();
  });
  await sleep(800);
  await page.evaluate(() => {
    const ok = document.querySelector('.swal2-confirm');
    if (ok) ok.click();
  });
  await sleep(800);
}

// Modals here have no Escape handler: dismiss the topmost one through its own
// close/cancel control so the next screenshot is not shot through an overlay.
async function closeTopModal(page) {
  const before = await page.evaluate(() => document.querySelectorAll('.modal-overlay').length);
  await page.evaluate(() => {
    const modal = [...document.querySelectorAll('.modal-content')].pop();
    if (!modal) return;
    const btn =
      modal.querySelector('.modal-close-btn') ||
      [...modal.querySelectorAll('button')].find((b) => /^\s*(cancel|close)\s*$/i.test(b.textContent));
    if (btn) btn.click();
  });
  // A modal left open swallows the next shot — the one after it then captures
  // this dialog instead of its own. Wait for it to actually go, and say so if
  // it does not, rather than shooting through it.
  for (let i = 0; i < 10; i++) {
    await sleep(200);
    const now = await page.evaluate(() => document.querySelectorAll('.modal-overlay').length);
    if (now < before) return;
  }
  console.warn('  !! a modal would not close');
}

async function scrollAndShoot(page, base) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(400);
  await shot(page, `${base}_top`);
  const max = await page.evaluate(() => document.documentElement.scrollHeight);
  const vh = VIEW.height;
  if (max > vh * 1.4) {
    await page.evaluate((y) => window.scrollTo(0, y), Math.floor((max - vh) / 2));
    await sleep(400);
    await shot(page, `${base}_middle`);
    await page.evaluate((y) => window.scrollTo(0, y), max);
    await sleep(400);
    await shot(page, `${base}_bottom`);
  }
}

// The mock YNAB key is fake, so the YNAB API is answered here, from memory: the
// accounts of the mock budgets (ids match the mock off-budget map and write
// guard), their movements, and the writes of a migration. Nothing reaches YNAB:
// whatever is not handled below is refused.
function createFakeYnab() {
  const account = (id, name, eur, onBudget = false) => ({
    id, name, type: onBudget ? 'checking' : 'otherAsset', on_budget: onBudget, closed: false, deleted: false,
    balance: Math.round(eur * 1000), cleared_balance: Math.round(eur * 1000), uncleared_balance: 0,
    transfer_payee_id: `pay-${id}`,
  });
  const accounts = {
    'mock-budget-id': [
      account('mock-acc-checking', 'Conto Corrente', 12000, true),
      account('mock-acc-degiro', 'Degiro', 46015),
      account('mock-acc-directa', 'Directa', 92266.5),
      account('mock-acc-goal-house', '🎯 House', 0),
      account('mock-acc-goal-car', '🎯 New car', 0),
      account('mock-acc-growth', '🏦 Main Strategy', 0),
      account('mock-acc-fondo', 'Fondo Pensione', 14200),
    ],
    'mock-budget-personal': [account('mock-acc-tr', 'Trade Republic', 18500)],
  };
  const opening = new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10);
  const transactions = Object.values(accounts).flat()
    .filter((a) => a.balance)
    .map((a) => ({ id: `open-${a.id}`, account_id: a.id, date: opening, amount: a.balance, cleared: 'cleared', deleted: false }));
  let seq = 1;

  const refresh = (list) => {
    for (const a of list) {
      const own = transactions.filter((t) => t.account_id === a.id);
      a.balance = own.reduce((s, t) => s + t.amount, 0);
      a.cleared_balance = own.filter((t) => t.cleared !== 'uncleared').reduce((s, t) => s + t.amount, 0);
      a.uncleared_balance = a.balance - a.cleared_balance;
    }
  };

  const create = (list, input) => {
    const t = { ...input, id: `tx-${seq++}`, deleted: false };
    transactions.push(t);
    const other = list.find((a) => a.transfer_payee_id === input.payee_id);
    if (other) {
      const twin = { ...t, id: `tx-${seq++}`, account_id: other.id, amount: -t.amount, import_id: undefined, transfer_account_id: t.account_id, transfer_transaction_id: t.id };
      Object.assign(t, { transfer_account_id: other.id, transfer_transaction_id: twin.id });
      transactions.push(twin);
    }
    return t;
  };

  return (method, url, body) => {
    const [budgetId, kind, id, sub] = new global.URL(url).pathname.split('/').slice(3).map(decodeURIComponent);
    const list = accounts[budgetId];
    if (!list) return null;
    if (kind === 'accounts' && method === 'GET' && !id) return { accounts: list };
    if (kind === 'accounts' && method === 'GET' && sub === 'transactions') {
      return { transactions: transactions.filter((t) => t.account_id === id) };
    }
    if (kind === 'accounts' && method === 'POST') {
      const created = account(`mock-acc-new-${seq++}`, body.account.name, 0);
      list.push(created);
      return { account: created };
    }
    if (kind === 'transactions' && method === 'POST') {
      const saved = body.transactions.map((t) => create(list, t));
      refresh(list);
      return { transactions: saved, duplicate_import_ids: [] };
    }
    if (kind === 'transactions' && method === 'PUT') {
      const t = transactions.find((x) => x.id === id);
      if (!t) return null;
      Object.assign(t, body.transaction);
      refresh(list);
      return { transaction: t };
    }
    return null;
  };
}

async function interceptYnab(page) {
  const ynab = createFakeYnab();
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    if (!req.url().startsWith('https://api.ynab.com/')) return req.continue();
    if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: cors });
    const data = ynab(req.method(), req.url(), req.postData() ? JSON.parse(req.postData()) : undefined);
    return req.respond({
      status: data ? 200 : 401,
      contentType: 'application/json',
      headers: cors,
      body: JSON.stringify(data ? { data } : { error: { id: '401', name: 'unauthorized', detail: 'mock' } }),
    });
  });
}

// Clicks the first visible button whose text matches, inside `scope` (a
// selector; the last match wins, so '.modal-content' is the topmost modal).
async function clickButton(page, source, scope = 'body') {
  const ok = await page.evaluate((source, scope) => {
    const re = new RegExp(source, 'i');
    const root = [...document.querySelectorAll(scope)].pop();
    const btn = [...(root?.querySelectorAll('button') ?? [])].find((b) => !b.disabled && re.test(b.textContent.trim()));
    if (!btn) return false;
    btn.scrollIntoView({ block: 'center' });
    btn.click();
    return true;
  }, source, scope);
  if (!ok) console.warn(`  !! button not found: ${source}`);
  await sleep(600);
  return ok;
}

// Brings the first heading (or any `selector`) whose text matches to the top.
async function scrollTo(page, source, selector = 'h2, h3, h4') {
  const ok = await page.evaluate((source, selector) => {
    const el = [...document.querySelectorAll(selector)].find((e) => new RegExp(source, 'i').test(e.textContent.trim()));
    if (!el) return false;
    el.scrollIntoView({ block: 'start' });
    window.scrollBy(0, -90);
    return true;
  }, source, selector);
  if (!ok) console.warn(`  !! not found on the page: ${source}`);
  await sleep(500);
  return ok;
}

// A shot taller than the usual window, for modals and pages that need it.
async function tallShot(page, name, height) {
  const before = page.viewport();
  await page.setViewport({ ...before, height });
  await sleep(700);
  await shot(page, name);
  await page.setViewport(before);
  await sleep(300);
}

const sections = {};

// ---------- DASHBOARD ----------
sections.dashboard = async (page) => {
  console.log('Dashboard');
  await navTo(page, 'Dashboard');
  await sleep(800);
  await shot(page, 'dashboard_top');
  if (await scrollTo(page, '^broker performance')) await shot(page, 'dashboard_middle');
  if (await scrollTo(page, '^rebalancing: main strategy')) await shot(page, 'dashboard_bottom');

  // Goal matching: the table of the portfolio whose targets are in €
  const goalMatchingFound = await page.evaluate(() => {
    const h = [...document.querySelectorAll('h3')].find((e) => /^capex matching:/i.test(e.textContent.trim()));
    if (h) { h.scrollIntoView({ block: 'start' }); window.scrollBy(0, -80); return true; }
    return false;
  });
  if (goalMatchingFound) {
    await sleep(500);
    await shot(page, 'dashboard_goal_matching');
  }

  // Withdrawal simulation: open the "Simulate Withdrawal" popup
  const withdrawalClicked = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) =>
      /simulate withdrawal/i.test(b.textContent)
    );
    if (btn) {
      btn.scrollIntoView({ block: 'center' });
      btn.click();
      return true;
    }
    return false;
  });
  if (withdrawalClicked) {
    await sleep(600);
    // Enter an amount and run the simulation, so the shot shows the resulting
    // sell plan (gross vs net, tax and commissions) rather than an empty form.
    await fillField(page, 'net cash needed', '10000');
    await page.evaluate(() => {
      const overlay = [...document.querySelectorAll('.modal-overlay')].pop();
      const btn = [...(overlay?.querySelectorAll('button') ?? [])].find(
        (b) => b.textContent.trim() === 'Calculate'
      );
      if (btn) btn.click();
    });
    await sleep(700);
    await shot(page, 'dashboard_withdrawal_simulation');
    // The withdrawal modal does not close on Escape — click its × button.
    await page.evaluate(() => {
      const overlay = document.querySelector('.modal-overlay') || document.body;
      const x = [...overlay.querySelectorAll('button')].find((b) =>
        /^[×✕☒x]$/i.test(b.textContent.trim())
      );
      if (x) x.click();
      else document.querySelector('.modal-close-btn, .modal-close, .close-btn')?.click();
    });
    await sleep(400);
  }

  // Trade-cost popover: click an Action / Buy Only cell (TradeCostInfo span)
  // in the first rebalancing table to reveal spread + commission estimates.
  const tradeCostClicked = await page.evaluate(() => {
    const spans = [...document.querySelectorAll('span[style*="help"]')];
    const target = spans.find((s) => s.getBoundingClientRect().width > 0);
    if (target) {
      target.scrollIntoView({ block: 'center' });
      return true;
    }
    return false;
  });
  if (tradeCostClicked) {
    await sleep(400);
    await page.evaluate(() => {
      const spans = [...document.querySelectorAll('span[style*="help"]')];
      const target = spans.find((s) => {
        const r = s.getBoundingClientRect();
        return r.width > 0 && r.top > 100 && r.top < 700;
      });
      if (target) target.click();
    });
    await sleep(600);
    await shot(page, 'dashboard_trade_cost_popover');
    // The popover is a click-toggle: re-click the same span to close it.
    await page.evaluate(() => {
      const spans = [...document.querySelectorAll('span[style*="help"]')];
      const target = spans.find((s) => {
        const r = s.getBoundingClientRect();
        return r.width > 0 && r.top > 100 && r.top < 700;
      });
      if (target) target.click();
    });
    await sleep(400);
  }

  // Concretize a virtual bond: the "Concretizza" button on the placeholder's
  // row opens the proposal modal with real bonds matching the maturity window.
  // Prefer the goal-matching table's rung: its modal also proposes how many
  // units to buy to reach the rung's € target.
  const concretizeClicked = await page.evaluate(() => {
    const all = [...document.querySelectorAll('button')].filter(
      (b) => b.textContent.trim() === 'Concretizza'
    );
    const btn = all.find((b) => /capex matching:/i.test(b.closest('.allocation-card')?.textContent || '')) || all[0];
    if (btn) {
      btn.scrollIntoView({ block: 'center' });
      btn.click();
      return true;
    }
    return false;
  });
  if (concretizeClicked) {
    // Wait for the bond proposals to load (server-side scrape, up to ~20 s)
    for (let i = 0; i < 20; i++) {
      const loaded = await page.evaluate(() => {
        const overlay = [...document.querySelectorAll('.modal-overlay')].pop();
        return overlay ? overlay.querySelectorAll('tbody tr').length > 0 : false;
      });
      if (loaded) break;
      await sleep(1000);
    }
    // Select the top proposal (fills ISIN, label and price) and take
    // the suggested lot quantity ("Use"), so the shot shows the proposal.
    await page.evaluate(() => {
      const overlay = [...document.querySelectorAll('.modal-overlay')].pop();
      const row = overlay?.querySelector('tbody tr');
      if (row) row.click();
    });
    await sleep(300);
    await page.evaluate(() => {
      const overlay = [...document.querySelectorAll('.modal-overlay')].pop();
      const use = [...(overlay?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === 'Use');
      if (use) use.click();
    });
    await sleep(300);
    await shot(page, 'dashboard_concretize_modal');
    await page.evaluate(() => {
      const overlay = [...document.querySelectorAll('.modal-overlay')].pop();
      const x = [...(overlay?.querySelectorAll('button') ?? [])].find(
        (b) => b.textContent.trim() === '×'
      );
      if (x) x.click();
    });
    await sleep(400);
  }
};

// ---------- STATS ----------
sections.stats = async (page) => {
  console.log('Stats');
  await navTo(page, 'Stats');
  await sleep(700);
  await scrollAndShoot(page, 'stats');
  // Switch through the stats tabs
  const statsTabs = await page.evaluate(() =>
    [...document.querySelectorAll('.stats-tab')].map((b) => b.textContent.trim())
  );
  console.log('  stats tabs found:', statsTabs);
  // Overview is the default tab, already covered by scrollAndShoot above.
  for (const label of ['By Portfolio', 'By Broker']) {
    const clicked = await page.evaluate((label) => {
      const btn = [...document.querySelectorAll('button,a')].find(
        (b) => b.textContent.trim().toLowerCase() === label.toLowerCase()
      );
      if (btn) {
        btn.click();
        return true;
      }
      return false;
    }, label);
    if (clicked) {
      // scrollAndShoot left the page at the bottom: come back up so the shot
      // starts at the tab bar, and give the pies time to finish drawing —
      // caught mid-animation they render as slivers.
      await page.evaluate(() => window.scrollTo(0, 0));
      await sleep(2200);
      const slug = label.toLowerCase().replace(/\s+/g, '_');
      await shot(page, `stats_${slug}`);
    }
  }

  // The group's borrowed slice in the pyramid, named on hover.
  const clickStats = (selector, label) => page.evaluate((selector, label) => {
    [...document.querySelectorAll(selector)].find((b) => b.textContent.trim() === label)?.click();
  }, selector, label);
  await clickStats('.stats-tab', 'Overview');
  await sleep(2000);
  if (await scrollTo(page, '^(goal|bucket).*distribution|pyramid')) {
    const growth = await page.evaluateHandle(() =>
      [...document.querySelectorAll('div')].filter((d) => d.children.length <= 2 && /^Growth \d/.test(d.textContent.trim())).pop() ?? null);
    if (growth.asElement()) await growth.asElement().hover();
    else console.warn('  !! no Growth slice to hover');
    await sleep(500);
    await shot(page, 'stats_goal_pyramid_merged');
  }

  // Portfolio chips: a selection of the first two, then back to everything —
  // the choice is persisted and must not leak into the later shots.
  await clickStats('.stats-tab', 'Overview');
  await clickStats('.stats-scope-actions button', 'None');
  for (const i of [0, 1]) {
    await sleep(200);
    await page.evaluate((i) => document.querySelectorAll('.stats-scope-chip')[i]?.click(), i);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(2200);
  await shot(page, 'stats_portfolio_filter');
  await clickStats('.stats-scope-actions button', 'All');
  await sleep(300);
};

// ---------- FUND RELOCATION ----------
sections.fundRelocation = async (page) => {
  console.log('Capital Allocation');
  await navTo(page, 'Capital Allocation');
  await sleep(700);
  // Move money between two different portfolios so the shots show a real plan
  // (sell/buy legs, friction, before/after) instead of an empty form.
  await page.evaluate(() => {
    const setSelect = (el, value) => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, value);
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const endpoints = [...document.querySelectorAll('.reloc-endpoint')];
    if (endpoints.length < 2) return;
    const from = endpoints[0].querySelector('select');
    const to = endpoints[1].querySelector('select');
    const pick = (el, name) => {
      const option = [...el.options].find((o) => o.textContent.startsWith(name));
      if (option) setSelect(el, option.value);
    };
    // Two different goals, otherwise the before/after pyramid barely moves and
    // the screenshot fails to show what the page is for.
    pick(from, 'Safety Net');
    pick(to, 'Main Strategy (group)');
  });
  await sleep(400);
  await fillField(page, 'net amount to invest', '20000');
  await sleep(900);
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(400);
  await tallShot(page, 'fund_relocation_flows', 1300);
  if (await scrollTo(page, 'Portfolio', '.reloc-endpoint')) await tallShot(page, 'fund_relocation_top', 1300);
  if (await scrollTo(page, '^cost of the move')) await tallShot(page, 'fund_relocation_middle', 1300);
  if (await scrollTo(page, '^bucket pyramid')) await tallShot(page, 'fund_relocation_bottom', 1100);
  // The before/after Stats charts get their own shot: they are the point of the section.
  await page.evaluate(() => {
    const h = [...document.querySelectorAll('.reloc-section-title')].find((x) =>
      x.textContent.includes('Stats charts')
    );
    if (h) h.scrollIntoView();
  });
  await sleep(600);
  await shot(page, 'fund_relocation_charts');
};

// ---------- PERFORMANCE ----------
sections.performance = async (page) => {
  console.log('Performance');
  await navTo(page, 'Performance');
  await sleep(1200);
  await shot(page, 'performance_page');
  // Switch the scope selector to a single asset to show the per-asset price series + caveat badges
  const assetScoped = await page.evaluate(() => {
    const sel = document.querySelector('select');
    if (!sel) return false;
    const opt = [...sel.options].find((o) => o.value === 'a:IE00B1FZS798');
    if (!opt) return false;
    sel.value = opt.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  });
  if (assetScoped) {
    await sleep(900);
    await shot(page, 'performance_asset');
    // The world ETF on its unit price over MAX: buys marked on the line,
    // with the near-the-high / on-a-dip split below.
    await page.evaluate(() => {
      const sel = document.querySelector('select');
      sel.value = [...sel.options].find((o) => o.value === 'a:IE00B4L5Y983')?.value ?? sel.value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      for (const label of ['Unit price', 'MAX']) {
        [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === label)?.click();
      }
    });
    await sleep(900);
    await page.evaluate(() => document.querySelector('.apexcharts-canvas')?.scrollIntoView({ block: 'center' }));
    await shot(page, 'performance_purchases');
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '1Y')?.click();
    });
    // back to Net Worth scope for the risk-metrics shot
    await page.evaluate(() => {
      const sel = document.querySelector('select');
      if (sel) {
        sel.value = sel.options[0].value;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    await sleep(900);
  }
  if (await clickButton(page, 'underwater')) {
    await sleep(1200);
    await scrollTo(page, '^distance from peak', 'div');
    await shot(page, 'performance_drawdown');
    await clickButton(page, 'underwater');
  }
};

// ---------- EXPENSE ANALYSIS ----------
sections.expensePlanning = async (page) => {
  console.log('Expense Planning');
  await navTo(page, 'Expense Planning');
  await sleep(1000);
  await tallShot(page, 'summary_analysis_top', 1100);
  if (await scrollTo(page, '^spending by macro')) await tallShot(page, 'summary_analysis_middle', 1300);
  if (await scrollTo(page, '^liquidity')) await tallShot(page, 'summary_analysis_bottom', 1100);
  await clickButton(page, '^configure$');
  // The category mapping (nature + account) and the liquidity coverage under it.
  const mappingFound = await page.evaluate(() => {
    const h = [...document.querySelectorAll('h3')].find((e) => /^category mapping$/i.test(e.textContent.trim()));
    if (h) { h.scrollIntoView({ block: 'start' }); return true; }
    return false;
  });
  if (mappingFound) {
    await sleep(400);
    await shot(page, 'summary_macro_mapping');
  }
};

// ---------- TRANSACTIONS ----------
sections.transactions = async (page) => {
  console.log('Transactions');
  await navTo(page, 'Transactions');
  await sleep(700);
  // Fill (never submit) the quick-add form so the shot shows it in use
  await fillField(page, 'ticker / symbol', 'IE00B4L5Y983');
  await fillField(page, '^quantity', '10');
  await fillField(page, 'price per unit', '95.50');
  await fillField(page, '^portfolio', 'mock-p-main');
  await fillField(page, '^broker', 'b3');
  await sleep(300);
  await shot(page, 'transactions_page');
  // Cycle the Group By button: None → Portfolio → Broker → Asset (Ticker)
  const groupShots = [
    ['transactions_group_by_portfolio', 'Portfolio'],
    ['transactions_group_by_broker', 'Broker'],
    ['transactions_group_by_asset', 'Ticker'],
  ];
  for (const [shotName] of groupShots) {
    const cycled = await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) =>
        /group by:/i.test(b.textContent)
      );
      if (btn) {
        btn.click();
        return true;
      }
      return false;
    });
    if (!cycled) break;
    await sleep(600);
    await shot(page, shotName);
  }
  // back to ungrouped
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) =>
      /group by:/i.test(b.textContent)
    );
    if (btn) btn.click();
  });
  await sleep(400);
  // Open Import modal
  const importClicked = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) =>
      /import/i.test(b.textContent)
    );
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  });
  if (importClicked) {
    await sleep(600);
    await shot(page, 'transactions_import_modal');
    // Close the import modal via its close button (Escape alone does not dismiss it)
    await page.evaluate(() => {
      const x = document.querySelector('.modal-close-btn, .modal-close, .close-btn, button[aria-label="Close"]');
      if (x) x.click();
    });
    await sleep(400);
    // Safety net: if any modal overlay is still mounted, click its close button
    await page.evaluate(() => {
      const overlay = document.querySelector('.modal-overlay');
      if (overlay) {
        const x = overlay.querySelector('.modal-close-btn, .modal-close, .close-btn');
        if (x) x.click();
      }
    });
    await sleep(300);
  }
  // Try inline edit: click first row's edit pencil if any
  const edited = await page.evaluate(() => {
    const btn = document.querySelector('button[title*="Edit" i], button[aria-label*="Edit" i]');
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  });
  if (edited) {
    await sleep(500);
    await shot(page, 'transaction_edit_inline');
    await page.keyboard.press('Escape');
    await sleep(300);
  }
  // Bulk edit toolbar — check first row checkbox
  const bulk = await page.evaluate(() => {
    const cb = document.querySelector('tbody input[type="checkbox"]');
    if (cb) {
      cb.click();
      return true;
    }
    return false;
  });
  if (bulk) {
    await sleep(400);
    await shot(page, 'transactions_bulk_edit');
    await page.evaluate(() => {
      const cb = document.querySelector('tbody input[type="checkbox"]');
      if (cb && cb.checked) cb.click();
    });
    await sleep(200);
  }
};

// ---------- PORTFOLIOS ----------
sections.portfolios = async (page) => {
  console.log('Portfolios');
  await navTo(page, 'Portfolios');
  await sleep(700);
  // The Security Buffer panel opens by default and has a shot of its own.
  await page.evaluate(() => document.querySelector('.sb-toggle[aria-expanded="true"]')?.click());
  await sleep(300);
  await shot(page, 'portfolios_page');
  // Open the first portfolio's allocation editor (Main Strategy → has the
  // "World Equity" market group) via the "Manage allocations" button.
  // Helper: expand an allocation group row (its ▸ button has title="Expand")
  // by matching the group label inside the row that owns the button.
  const expandGroup = (label) =>
    page.evaluate((label) => {
      const btns = [...document.querySelectorAll('button[title="Expand"]')];
      for (const b of btns) {
        let row = b;
        while (row.parentElement && row.parentElement.querySelectorAll('button[title="Expand"]').length === 1) {
          row = row.parentElement;
        }
        if (row.textContent && row.textContent.toLowerCase().includes(label.toLowerCase())) {
          b.click();
          return true;
        }
      }
      if (btns.length === 1) { btns[0].click(); return true; }
      return false;
    }, label);
  const targets = await page.evaluate(() => {
    const btn = document.querySelector('button[aria-label="Manage allocations"], button[title="Allocations"]');
    if (btn) { btn.click(); return true; }
    return false;
  });
  // The allocations modal does not close on Escape — click its "Done" button.
  const closeAllocationsModal = async () => {
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find(
        (b) => b.textContent.trim() === 'Done'
      );
      if (btn) btn.click();
    });
    await sleep(400);
  };
  if (targets) {
    await sleep(700);
    await shot(page, 'portfolio_targets');
    // Expand the World Equity allocation group to reveal members, priority and rules
    const expanded = await expandGroup('world equity');
    if (expanded) {
      await sleep(500);
      await shot(page, 'portfolio_allocation_group');
    }
    await closeAllocationsModal();
  }

  // Helper: open "Manage allocations" for the card containing a given name.
  // For each button, find the widest ancestor still containing only THAT
  // button (= its portfolio card) and match the portfolio name there —
  // matching on any shared ancestor would always pick the first card.
  const openAllocationsFor = (name) =>
    page.evaluate((name) => {
      const sel = 'button[aria-label="Manage allocations"], button[title="Allocations"]';
      const btns = [...document.querySelectorAll(sel)];
      for (const b of btns) {
        let card = b;
        while (card.parentElement && card.parentElement.querySelectorAll(sel).length === 1) {
          card = card.parentElement;
        }
        if (card.textContent && card.textContent.includes(name)) {
          b.click();
          return true;
        }
      }
      return false;
    }, name);

  // Safety Net → allocations with the virtual-bond placeholder row
  if (await openAllocationsFor('Safety Net')) {
    await sleep(700);
    await shot(page, 'portfolio_virtual_bond');
    // Open the "+ Add Virtual Bond" form
    const vbFormOpened = await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) =>
        /add virtual bond/i.test(b.textContent)
      );
      if (btn) {
        btn.scrollIntoView({ block: 'center' });
        btn.click();
        return true;
      }
      return false;
    });
    if (vbFormOpened) {
      await sleep(500);
      await fillField(page, '^label$', 'BTP ladder ~2035');
      await fillField(page, 'maturity date', '2035-03-01');
      await fillField(page, '^universe$', 'IT');
      await sleep(300);
      await shot(page, 'portfolio_virtual_bond_form');
    }
    await closeAllocationsModal();
  }

  // Goal Ladder → targets in € (goal-matching mode), rows fed by YNAB goals
  if (await openAllocationsFor('Goal Ladder')) {
    await sleep(700);
    await shot(page, 'portfolio_amount_targets');
    await closeAllocationsModal();
  }

  // Tactical Tilt → weighted allocation group (intra-group weight %)
  if (await openAllocationsFor('Tactical Tilt')) {
    await sleep(700);
    const tiltExpanded = await expandGroup('em + dividend tilt');
    if (tiltExpanded) {
      await sleep(500);
      await shot(page, 'portfolio_group_weighted');
    }
    await closeAllocationsModal();
  }
};

// ---------- PORTFOLIOS: GROUP RATIO AND SECURITY BUFFER ----------
sections.portfolioPanels = async (page) => {
  await navTo(page, 'Portfolios');
  await page.evaluate(() => document.querySelector('button[aria-label="Edit group ratio"]')?.click());
  await sleep(600);
  await shot(page, 'portfolio_group_ratio');
  await closeTopModal(page);
  await page.evaluate(() => document.querySelector('.sb-toggle[aria-expanded="false"]')?.click());
  await sleep(600);
  await scrollTo(page, 'security buffer target', '.sb-toggle');
  await tallShot(page, 'portfolio_security_buffer', 1300);
};

// ---------- GOALS ----------
sections.goals = async (page) => {
  console.log('Buckets');
  await navTo(page, 'Buckets');
  await sleep(800);
  await shot(page, 'goals_page');
  const newGoal = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) =>
      /new bucket|add bucket|create bucket|\+ bucket/i.test(b.textContent)
    );
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  });
  if (newGoal) {
    await sleep(600);
    await fillField(page, '^title', 'Education');
    await fillField(page, '^description', 'University fees, 15-year horizon');
    await fillField(page, '^order', '4');
    await sleep(300);
    await shot(page, 'goal_form_modal');
    await page.keyboard.press('Escape');
    await sleep(300);
  }
};

// ---------- BROKERS ----------
sections.brokers = async (page) => {
  console.log('Brokers');
  await navTo(page, 'Brokers');
  await sleep(700);
  await shot(page, 'brokers_page');
  // Update liquidity — YNAB balances and accrued interest in one preview
  const liquidityUpdateClicked = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) =>
      /update liquidity/i.test(b.textContent)
    );
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  });
  if (liquidityUpdateClicked) {
    await sleep(800);
    await shot(page, 'brokers_update_liquidity_modal');
    await closeTopModal(page);
  }
  // Edit Broker modal — shows the commission plan, the minimum liquidity and
  // what wiring money out of this account costs.
  // The title has to match exactly: a substring match on "edit" also catches
  // the "Credit the interest…" tooltip on the Update liquidity button, which
  // would re-open that dialog and shoot it instead.
  const brokerEditClicked = await page.evaluate(() => {
    const btn = document.querySelector('.broker-card button[title="Edit"]');
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  });
  if (brokerEditClicked) {
    await sleep(500);
    // The transfer cost sits just below the commission plan: scroll it into
    // view so one shot covers both.
    await page.evaluate(() => {
      const modal = [...document.querySelectorAll('.modal-content')].pop();
      const label = [...(modal?.querySelectorAll('label') ?? [])].find((l) =>
        /transfer cost/i.test(l.textContent)
      );
      if (label) label.scrollIntoView({ block: 'center' });
    });
    await sleep(400);
    await shot(page, 'brokers_edit_modal_commission');
    await closeTopModal(page);
  }
  // Same modal on a remunerated broker, scrolled to its cash remuneration plan
  const remuneratedEditClicked = await page.evaluate(() => {
    const card = [...document.querySelectorAll('.broker-card')].find((c) =>
      c.textContent.includes('\u{1F4B0}')
    );
    const btn = card?.querySelector('button[title="Edit"]');
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  });
  if (remuneratedEditClicked) {
    await sleep(500);
    await page.evaluate(() => {
      const modal = [...document.querySelectorAll('.modal-content')].pop();
      if (modal) modal.scrollTop = modal.scrollHeight;
    });
    await sleep(400);
    await shot(page, 'brokers_edit_modal_remuneration');
    await closeTopModal(page);
  }
};

// ---------- FORECAST ----------
sections.forecast = async (page) => {
  console.log('Forecast');
  await navTo(page, 'Forecast');
  await sleep(800);
  await shot(page, 'forecast_ok');
  // Monte Carlo (volatility) simulation toggle
  const mcOn = await page.evaluate(() => {
    const label = [...document.querySelectorAll('label')].find((l) => /monte carlo/i.test(l.textContent));
    const cb = label?.parentElement?.querySelector('input[type="checkbox"]');
    if (cb) { cb.click(); return true; }
    return false;
  });
  if (mcOn) {
    await sleep(1000);
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(300);
    await shot(page, 'forecast_montecarlo');
    // turn it back off so the risky/failed shots below use the deterministic plan
    await page.evaluate(() => {
      const label = [...document.querySelectorAll('label')].find((l) => /monte carlo/i.test(l.textContent));
      const cb = label?.parentElement?.querySelector('input[type="checkbox"]');
      if (cb) cb.click();
    });
    await sleep(500);
  }
  if (await clickButton(page, '^cash-flow table$')) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await tallShot(page, 'forecast_cashflow_table', 1100);
    await clickButton(page, '^chart$');
  }
  // Simulate drawdown: script a bear market into the deterministic projection
  // so the panel (assumptions per class, trough vs the undisturbed plan) and
  // the dented chart are both in the shot.
  const clickStarting = (text) =>
    page.evaluate((text) => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(text));
      if (btn) { btn.click(); return true; }
      return false;
    }, text);
  if (await clickStarting('⚡ Simulate drawdown')) {
    await sleep(500);
    if (await clickStarting('Bear market')) {
      await sleep(1500);
      await page.setViewport({ width: VIEW.width, height: 1300 });
      await page.evaluate(() => window.scrollTo(0, 0));
      await sleep(1200);
      await shot(page, 'forecast_drawdown');
      await page.setViewport(VIEW);
      await sleep(300);
      // Toggle the scenario off and close the panel: the risky/failed shots
      // below are tuned on the undisturbed plan.
      await clickStarting('Bear market');
      await sleep(400);
      await clickStarting('⚡ Simulate drawdown');
      await sleep(600);
    } else {
      console.warn('  !! drawdown scenario "Bear market" not found');
    }
  }
  // Push the plan into risky/failed by inflating the monthly expense. The field
  // is disabled while the YNAB averages drive the cashflow, so untick those
  // first — otherwise the typing is a no-op and both shots stay "Sustainable".
  const averagesOff = await page.evaluate(() => {
    const label = [...document.querySelectorAll('label')].find((l) => /use these averages/i.test(l.textContent));
    const cb = label?.parentElement?.querySelector('input[type="checkbox"]');
    if (!cb) return false;
    if (cb.checked) cb.click();
    return true;
  });
  if (!averagesOff) console.warn('  !! "Use these averages" toggle not found');
  await sleep(600);
  const expenseInputs = await page.$$('input[type="number"]');
  if (expenseInputs.length) {
    const idx = await page.evaluate(() => {
      const inputs = [...document.querySelectorAll('input[type="number"]')];
      return inputs.findIndex((inp) =>
        /monthly expenses/i.test(inp.previousElementSibling?.textContent || '')
      );
    });
    if (idx >= 0) {
      // Tuned against the mock dataset: the fragile band is narrow, and past it
      // the plan goes straight to insolvency.
      await expenseInputs[idx].click({ clickCount: 3 });
      await expenseInputs[idx].type('6660');
      await sleep(800);
      await shot(page, 'forecast_riskyplan');
      await expenseInputs[idx].click({ clickCount: 3 });
      await expenseInputs[idx].type('9000');
      await sleep(800);
      await shot(page, 'forecast_failed');
      // restore: hand the cashflow back to the YNAB averages
      await page.evaluate(() => {
        const label = [...document.querySelectorAll('label')].find((l) => /use these averages/i.test(l.textContent));
        const cb = label?.parentElement?.querySelector('input[type="checkbox"]');
        if (cb && !cb.checked) cb.click();
      });
      await sleep(400);
    } else {
      console.warn('  !! Monthly Expenses input not found');
    }
  }
};

// ---------- PAC ----------
sections.pac = async (page) => {
  console.log('PAC');
  await navTo(page, 'PAC');
  await sleep(800);
  await shot(page, 'pac_plans');
  // Installments table (registered / skipped / due rows)
  const scheduleFound = await page.evaluate(() => {
    const h = [...document.querySelectorAll('h2')].find((e) => /installments/i.test(e.textContent));
    if (h) { h.scrollIntoView({ block: 'start' }); return true; }
    return false;
  });
  if (scheduleFound) {
    await sleep(400);
    await shot(page, 'pac_schedule');
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(300);
  }
  // New-plan form, filled in: assets are picked by their descriptive label,
  // and the live preview shows the resulting quantity / fee / residue.
  const pacFormOpened = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => /new plan/i.test(b.textContent));
    if (btn) { btn.click(); return true; }
    return false;
  });
  if (pacFormOpened) {
    await sleep(500);
    await fillField(page, '^name$', 'Monthly world-equity accumulation');
    await fillField(page, '^asset$', 'IE00B4L5Y983');
    await fillField(page, 'amount per installment', '500');
    await fillField(page, '^rounding$', 'floor-carry');
    await sleep(500);
    // The filled form is taller than the standard viewport (the modal caps at
    // 90vh): grow the window for this one shot so the rounding rule and the
    // live installment preview are visible too.
    await page.setViewport({ width: VIEW.width, height: 1300 });
    await sleep(500);
    await shot(page, 'pac_plan_form');
    await page.setViewport(VIEW);
    await sleep(300);
    await page.evaluate(() => {
      const overlay = [...document.querySelectorAll('.modal-overlay')].pop();
      const cancel = [...(overlay?.querySelectorAll('button') ?? [])].find(
        (b) => b.textContent.trim() === 'Cancel'
      );
      if (cancel) cancel.click();
    });
    await sleep(400);
  }
  // Confirm-installment modal on the first due row (price resolved from the
  // local history, with quantity / fee / parked residue preview).
  const pacConfirmOpened = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.pac-schedule-table button')].find(
      (b) => b.textContent.trim() === 'Confirm'
    );
    if (btn) { btn.scrollIntoView({ block: 'center' }); btn.click(); return true; }
    return false;
  });
  if (pacConfirmOpened) {
    await sleep(600);
    await shot(page, 'pac_confirm_modal');
    await page.evaluate(() => {
      const overlay = [...document.querySelectorAll('.modal-overlay')].pop();
      const cancel = [...(overlay?.querySelectorAll('button') ?? [])].find(
        (b) => b.textContent.trim() === 'Cancel'
      );
      if (cancel) cancel.click();
    });
    await sleep(400);
  }
};

// ---------- YNAB GOALS ----------
sections.capex = async (page) => {
  console.log('Planned Capex');
  await navTo(page, 'Expense Planning');
  await sleep(500);
  await page.evaluate(() => {
    const tab = [...document.querySelectorAll('.ep-section-tabs button')].find((b) => b.textContent.trim().startsWith('Capex'));
    if (tab) tab.click();
  });
  await sleep(800);
  await shot(page, 'ynab_goals');
  await page.evaluate(() => document.querySelector('button[aria-label="Open setup of House Down Payment"]')?.click());
  await sleep(700);
  await tallShot(page, 'ynab_goal_setup', 1200);
  // Its allocation pinned to an asset of the goal-matching portfolio: the
  // dialog shows the covering asset and the row's € target.
  const pinOpened = await page.evaluate(() => {
    const row = [...document.querySelectorAll('.modal-content li')].find((r) => r.textContent.includes('Goal Ladder'));
    const btn = row?.querySelector('button[title="Edit"]');
    btn?.click();
    return !!btn;
  });
  await sleep(600);
  if (pinOpened) await shot(page, 'ynab_goal_pin_modal');
  else console.warn('  !! no pinned allocation to edit');
  await page.reload({ waitUntil: 'networkidle2' });
};

// ---------- YNAB OFF-BUDGET ----------
sections.writeback = async (page) => {
  console.log('YNAB Writeback');
  await navTo(page, 'YNAB Writeback');
  await sleep(1500);
  await shot(page, 'ynab_offbudget');

  await page.setViewport(PHONE);
  await sleep(700);
  await scrollTo(page, 'accounts by purpose');
  await shot(page, 'mobile_ynab_offbudget');
  await page.setViewport(VIEW);
  await sleep(500);

  // The dialogs, one after the other as they would be used: migrate Directa
  // (into the in-memory YNAB), ask for more on a goal, then let prices move.
  const modalShot = async (name) => {
    await page.setViewport({ ...VIEW, height: 1800 });
    await sleep(500);
    const modal = (await page.$$('.modal-content')).pop();
    if (modal) {
      await modal.screenshot({ path: path.join(OUT, `${name}.png`) });
      console.log('  ->', `screenshots/${name}.png`);
    } else console.warn(`  !! no dialog for ${name}`);
    await page.setViewport(VIEW);
  };
  const editStored = async (edit, arg) => {
    await page.evaluate(edit, arg);
    await page.reload({ waitUntil: 'networkidle2' });
    await navTo(page, 'YNAB Writeback');
    await sleep(1500);
  };
  const opened = await page.evaluate(() => {
    const card = [...document.querySelectorAll('.ytv-migration')].find((c) => c.textContent.includes('Directa'));
    const btn = card?.querySelector('.ytv-migrate');
    btn?.click();
    return !!btn;
  });
  if (!opened) return console.warn('  !! Directa has nothing to migrate');
  await sleep(700);
  await modalShot('ynab_offbudget_migrate');
  await page.evaluate(() => document.querySelector('.mgm-confirm input')?.click());
  await clickButton(page, '^write to ynab', '.modal-content');
  await sleep(1500);
  await closeTopModal(page);

  await editStored(() => {
    const key = 'portfolio_ynab_goal_allocations';
    const list = JSON.parse(localStorage.getItem(key));
    list.find((a) => a.id === 'yga-3').amount = 9000;
    localStorage.setItem(key, JSON.stringify(list));
  });
  if (await clickButton(page, '^reassign shares')) {
    await page.evaluate(() => document.querySelector('.rsm-sug')?.click());
    await sleep(500);
    await modalShot('ynab_offbudget_reassign');
    await closeTopModal(page);
  }

  await editStored((factor) => {
    const market = JSON.parse(localStorage.getItem('portfolio_market_data'));
    const history = JSON.parse(localStorage.getItem('portfolio_price_history'));
    for (const [ticker, m] of Object.entries(market)) {
      m.price = Math.round(m.price * factor * 100) / 100;
      const last = history[ticker]?.points.at(-1);
      if (last) last[1] = m.price;
    }
    localStorage.setItem('portfolio_market_data', JSON.stringify(market));
    localStorage.setItem('portfolio_price_history', JSON.stringify(history));
  }, 1.02);
  if (await clickButton(page, '^revalue')) await modalShot('ynab_offbudget_revalue');
};

// ---------- SETTINGS ----------
sections.settings = async (page) => {
  console.log('Settings');
  await navTo(page, 'General');
  await sleep(700);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await sleep(400);
  await shot(page, 'settings_bottom');
  // YNAB settings live on their own page under Settings › YNAB Integration.
  await navTo(page, 'YNAB Integration');
  await sleep(700);
  await shot(page, 'settings_ynab_integration');
  // YNAB write guard card (accounts served by the interception above).
  const guardCard = await page.$('.ywg');
  if (guardCard) {
    await page.evaluate(() => document.querySelector('.ywg')?.scrollIntoView({ block: 'center' }));
    await sleep(600);
    const file = path.join(OUT, 'settings_ynab_write_guard.png');
    await guardCard.screenshot({ path: file });
    console.log('  ->', path.relative(ROOT, file));
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  await navTo(page, 'General');
  await sleep(500);
  // Private Update Price card (public tier vs unlocked)
  const privateTierFound = await page.evaluate(() => {
    const h = [...document.querySelectorAll('h3')].find((e) => /private update price/i.test(e.textContent));
    if (h) { h.scrollIntoView({ block: 'center' }); return true; }
    return false;
  });
  if (privateTierFound) {
    await sleep(400);
    await shot(page, 'settings_private_tier');
  }
  // Price History backup / Update History section
  const historyFound = await page.evaluate(() => {
    const h = [...document.querySelectorAll('h3')].find((e) => /price history/i.test(e.textContent));
    if (h) { h.scrollIntoView({ block: 'center' }); return true; }
    return false;
  });
  if (historyFound) {
    await sleep(400);
    await shot(page, 'settings_price_history');
  }
  // Free Buy Promotions card + its "Add free ISIN list" popup
  const freeBuyFound = await page.evaluate(() => {
    const h = [...document.querySelectorAll('h2, h3')].find((e) =>
      /free buy promotions/i.test(e.textContent)
    );
    if (h) {
      h.scrollIntoView({ block: 'center' });
      return true;
    }
    return false;
  });
  if (freeBuyFound) {
    await sleep(400);
    await shot(page, 'settings_free_buy');
    const promoOpened = await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) =>
        /add free isin list/i.test(b.textContent)
      );
      if (btn) {
        btn.click();
        return true;
      }
      return false;
    });
    if (promoOpened) {
      await sleep(500);
      // Fill the free-text area with a sample promo list
      const ta = await page.$('textarea');
      if (ta) {
        await ta.type('Promo del mese: IE00B4L5Y983 (SWDA), IE00B3RBWM25 (VWRL)');
        await sleep(300);
      }
      await shot(page, 'settings_free_buy_modal');
      // Close without saving
      await page.evaluate(() => {
        const h3 = [...document.querySelectorAll('h3')].find((e) =>
          /free buy isins/i.test(e.textContent)
        );
        const x = h3?.parentElement?.querySelector('button');
        if (x) x.click();
      });
      await sleep(400);
    }
  }
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await sleep(300);
  // Mock-data confirm popup
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) =>
      b.textContent.includes('Load Mock Data')
    );
    if (btn) {
      btn.scrollIntoView();
      btn.click();
    }
  });
  await sleep(600);
  await shot(page, 'settings_mock_confirm');
  await page.evaluate(() => {
    const cancel = document.querySelector('.swal2-cancel');
    if (cancel) cancel.click();
  });
  await sleep(400);
};

// ---------- DISCLAIMER ----------
sections.disclaimer = async (page) => {
  console.log('Disclaimer');
  await navTo(page, 'Disclaimer');
  await sleep(700);
  await shot(page, 'disclaimer_page');
};

// ---------- PRICE UPDATE MODAL ----------
sections.priceUpdate = async (page) => {
  console.log('Price Update');
  await navTo(page, 'Transactions');
  await sleep(700);
  const priceClicked = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) =>
      /update.*price|refresh.*price/i.test(b.textContent)
    );
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  });
  if (priceClicked) {
    await sleep(1200);
    // Public tier: a "Limited public-tier update" warning appears first —
    // document it, then confirm to reach the live per-ISIN progress modal.
    const publicTierWarning = await page.evaluate(() =>
      !!document.querySelector('.swal2-confirm')
    );
    if (publicTierWarning) {
      await shot(page, 'price_update_public_tier');
      await page.evaluate(() => document.querySelector('.swal2-confirm')?.click());
      await sleep(1800);
    }
    await shot(page, 'updating_prices');
    // Wait for the batch to finish and capture the completed state with the
    // public-tier "cached · may be delayed" flags + spread/volatility extras.
    for (let i = 0; i < 30; i++) {
      const done = await page.evaluate(() =>
        [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Close')
      );
      if (done) break;
      await sleep(1000);
    }
    await shot(page, 'updating_prices_done');
    await page.evaluate(() => {
      const close = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Close');
      if (close) close.click();
    });
    await sleep(500);
    // Restore mock prices so later shots stay consistent with the demo dataset
    await loadMock(page);
  }
};

// ---------- MOBILE (dense expandable rows) ----------
sections.mobile = async (page) => {
  console.log('Mobile');
  await page.setViewport(PHONE);
  await navTo(page, 'Home');
  await sleep(1500);
  await shot(page, 'mobile_home');
  await navTo(page, 'Expense Planning');
  await clickButton(page, '^capex');
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(500);
  await scrollTo(page, 'capex', '.ygl-totals');
  await tallShot(page, 'mobile_ynab_goals', 1400);
  await navTo(page, 'Dashboard');
  await sleep(900);
  await shot(page, 'mobile_dashboard');
  await navTo(page, 'Transactions');
  await sleep(900);
  // Scroll down to the dense history list and expand the first row
  await page.evaluate(() => {
    const h = [...document.querySelectorAll('h2, h3')].find((e) =>
      /history/i.test(e.textContent)
    );
    if (h) h.scrollIntoView({ block: 'start' });
  });
  await sleep(500);
  await page.evaluate(() => {
    const row = document.querySelector('.mrow button, .mrow-main, .mrow > *');
    if (row) row.click();
  });
  await sleep(500);
  await shot(page, 'mobile_transactions_expanded');
};

// ---------- LOCK SCREEN (local encryption) ----------
sections.lock = async (page) => {
  // Last on purpose: once encryption is on, every load stops at the passphrase
  // prompt. The Puppeteer profile is throwaway, so nothing outlives the run.
  console.log('Lock screen');
  await page.setViewport(VIEW);
  await navTo(page, 'General');
  const encryptionStarted = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Enable encryption');
    if (btn) { btn.scrollIntoView({ block: 'center' }); btn.click(); return true; }
    return false;
  });
  if (encryptionStarted) {
    // Two SweetAlert prompts: choose the passphrase, then confirm it.
    for (let i = 0; i < 2; i++) {
      await page.waitForSelector('.swal2-input', { visible: true, timeout: 5000 });
      await page.type('.swal2-input', 'demo-passphrase');
      await page.click('.swal2-confirm');
      await sleep(900);
    }
    await sleep(2200);
    await page.reload({ waitUntil: 'networkidle2' });
    await sleep(800);
    await shot(page, 'unlock_screen');
  } else {
    console.warn('  !! "Enable encryption" button not found');
  }
};

// ---------- HOME ----------
sections.home = async (page) => {
  console.log('Home');
  await navTo(page, 'Home');
  await sleep(2500);
  await shot(page, 'home_top');
  if (await scrollTo(page, '^spending$')) await shot(page, 'home_bottom');
  if (await scrollTo(page, '^allocation and rebalancing')) await shot(page, 'home_rebalancing');
};

// ---------- OPERATIONS ----------
sections.operations = async (page) => {
  console.log('Operations');
  await navTo(page, 'Operations');
  await sleep(1500);
  await tallShot(page, 'operations_page', 1300);
  if (await clickButton(page, '^open plan')) {
    await sleep(1500);
    await tallShot(page, 'operations_investment_plan', 1300);
    await closeTopModal(page);
  }
};

// ---------- GOAL PYRAMID ----------
sections.goalPyramid = async (page) => {
  console.log('Goal Pyramid');
  await navTo(page, 'Goal Pyramid');
  await sleep(1500);
  for (const [i, name] of ['goals', 'levels', 'steps'].entries()) {
    await page.evaluate((i) => document.querySelectorAll('.wp-tabs button')[i]?.click(), i);
    await sleep(1500);
    await tallShot(page, `goal_pyramid_${name}`, 1200);
  }
};

// Each group runs in a browser of its own, side by side with the others: the
// sections of a group share one copy of the mock data, in this order.
const GROUPS = [
  ['home', 'operations', 'goalPyramid', 'dashboard', 'stats'],
  ['fundRelocation', 'performance', 'expensePlanning', 'transactions', 'portfolios', 'portfolioPanels', 'goals', 'brokers'],
  ['forecast', 'pac', 'capex', 'settings', 'disclaimer', 'writeback'],
  // 'lock' stays last: once encryption is on, every load stops at the prompt.
  ['mobile', 'priceUpdate', 'lock'],
];

async function runGroup(names) {
  // PUPPETEER_NO_SANDBOX=1 when running as root (containers, CI).
  const browser = await puppeteer.launch({
    headless: 'new',
    defaultViewport: VIEW,
    args: process.env.PUPPETEER_NO_SANDBOX ? ['--no-sandbox'] : [],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport(VIEW);
    await interceptYnab(page);
    await page.goto(URL, { waitUntil: 'networkidle2' });
    await sleep(800);
    await loadMock(page);
    for (const name of names) {
      try {
        await sections[name](page);
      } catch (e) {
        console.error(`  !! section "${name}" failed: ${e.message}`);
        process.exitCode = 1;
      }
      await page.setViewport(VIEW);
    }
  } finally {
    await browser.close();
  }
}

// Section names on the command line run only those.
const only = process.argv.slice(2);
const unknown = only.filter((n) => !sections[n]);
if (unknown.length) {
  console.error(`Unknown section: ${unknown.join(', ')}. Known: ${Object.keys(sections).join(', ')}`);
  process.exit(1);
}
const groups = GROUPS.map((g) => (only.length ? g.filter((n) => only.includes(n)) : g)).filter((g) => g.length);
await Promise.all(groups.map(runGroup));
console.log('Done.');
