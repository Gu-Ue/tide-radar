(() => {
  'use strict';

  const data = window.RADAR;
  const el = id => document.getElementById(id);
  if (!data) {
    const warning = document.createElement('p');
    warning.className = 'data-missing';
    warning.textContent = 'Snapshot data is missing. Open the dashboard with its generated data.js in the parent folder.';
    document.querySelector('main').prepend(warning);
    return;
  }

  const dollars = new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', maximumFractionDigits: 0,
  });
  const shortDollars = new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2,
  });
  const whole = new Intl.NumberFormat('en-US');
  const percent = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2, signDisplay: 'exceptZero' });
  const compact = value => value === null ? '—' : shortDollars.format(value);
  const money = value => value === null ? '—' : dollars.format(value);
  const growth = value => value === null ? '—' : `${percent.format(value)}%`;
  const age = value => value === null ? '—' : `${whole.format(value)}d`;
  const multiple = value => `${value.toFixed(3)}×`;
  const html = value => String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);

  const bySlug = new Map(data.rows.map(row => [row.slug, row]));
  const viewButtons = [...document.querySelectorAll('[data-view]')];
  const body = el('board-body');
  const head = el('board-head');
  const drawer = el('drawer');
  const detail = el('drawer-content');
  const search = el('search');
  const category = el('category');
  const chain = el('chain');
  const minTvl = el('min-tvl');
  const sort = el('sort');
  const query = new URLSearchParams(window.location.search);
  const state = {
    view: query.get('shot') === 'filtered' ? 'watchlist' : 'ranked',
    field: query.get('shot') === 'filtered' ? 'tvl_usd' : 'implied_value_usd',
    ascending: false,
  };
  let rankedSort = { field: state.field, ascending: false };
  let focusedSlug = null;
  let returnFocus = null;

  const columns = {
    rank: { label: 'Rank', numeric: true, ascending: true },
    name: { label: 'Protocol', ascending: true },
    category: { label: 'Category', ascending: true },
    chains: { label: 'Chains', numeric: false },
    tvl_usd: { label: 'TVL', numeric: true },
    change_7d: { label: '7d change', numeric: true },
    age_days: { label: 'Age', numeric: true },
    implied_value_usd: { label: 'Implied value', numeric: true },
    risk_level: { label: 'Risk' },
    mcap_usd: { label: 'Market cap', numeric: true },
  };
  const common = ['name', 'category', 'chains', 'tvl_usd', 'change_7d', 'age_days'];
  const rankedFields = ['rank', ...common, 'implied_value_usd', 'risk_level'];
  const liveFields = [...common, 'mcap_usd'];
  const primary = fields => [fields.includes('mcap_usd') ? 'mcap_usd' : 'implied_value_usd', 'tvl_usd', 'change_7d', 'age_days'];
  const riskOrder = { low: 1, medium: 2, high: 3 };

  function setSnapshot() {
    const date = new Date(`${data.as_of}T00:00:00Z`);
    el('snapshot-date').dateTime = data.as_of;
    el('snapshot-date').textContent = new Intl.DateTimeFormat('en-GB', {
      day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
    }).format(date);
    el('formula').textContent = data.formula;
    el('protocol-count').textContent = whole.format(data.protocol_count);
    el('pre-token-count').textContent = whole.format(data.pre_token_count);
    el('watchlist-count').textContent = `${data.watchlist_covered}/${data.watchlist_size}`;
    el('top-value').textContent = compact(data.rows[0]?.implied_value_usd ?? null);
    el('median-value').textContent = compact(data.median_implied_value_usd);
    el('tab-ranked-count').textContent = data.board_size;
    el('tab-watchlist-count').textContent = data.watchlist_covered;
    el('tab-live-count').textContent = data.live_size;
    el('floor-option').value = data.floor_usd;
    el('floor-option').textContent = compact(data.floor_usd);
    el('coverage-note').textContent = `Watchlist floor ${compact(data.floor_usd)} TVL · ${data.early_size} additional ranked protocols below the floor.`;
  }

  function viewRows() {
    if (state.view === 'live') return data.live;
    if (state.view === 'watchlist') return data.rows.filter(row => row.watchlist);
    return data.rows;
  }

  function setOptions(select, values) {
    const selected = select.value;
    const first = select.options[0];
    select.replaceChildren(first, ...[...new Set(values)].sort((a, b) => a.localeCompare(b))
      .map(value => new Option(value, value)));
    if (values.includes(selected)) select.value = selected;
  }

  function updateFilters() {
    const rows = viewRows();
    setOptions(category, rows.map(row => row.category ?? 'Uncategorized'));
    setOptions(chain, rows.flatMap(row => row.chains));
  }

  function sortValue(row) {
    if (state.field === 'chains') return row.chains.length;
    if (state.field === 'risk_level') return riskOrder[row.risk_level];
    return row[state.field];
  }

  function compare(a, b) {
    const left = sortValue(a);
    const right = sortValue(b);
    // Missing data stays at the end in either direction.
    if (left === null && right !== null) return 1;
    if (right === null && left !== null) return -1;
    const order = typeof left === 'string' ? left.localeCompare(right) : left - right;
    return order * (state.ascending ? 1 : -1) || (a.rank ?? 0) - (b.rank ?? 0) || a.slug.localeCompare(b.slug);
  }

  function matches(row, term) {
    return (!term || [row.name, row.slug].some(value => value.toLowerCase().includes(term))) &&
      (!category.value || (row.category ?? 'Uncategorized') === category.value) &&
      (!chain.value || row.chains.includes(chain.value)) &&
      row.tvl_usd >= Number(minTvl.value);
  }

  function updateSort(fields) {
    const options = primary(fields);
    if (!options.includes(state.field)) options.push(state.field);
    sort.replaceChildren(...options.map(field => new Option(columns[field].label, field)));
    sort.value = state.field;
  }

  function renderHead(fields) {
    head.innerHTML = `<tr>${fields.map(field => {
      const col = columns[field];
      const active = field === state.field;
      const arrow = active ? (state.ascending ? '↑' : '↓') : '↕';
      const classes = [col.numeric ? 'numeric' : '', field === 'implied_value_usd' ? 'value-heading' : ''].join(' ');
      return `<th scope="col" data-column="${field}" class="${classes}"${active ? ` aria-sort="${state.ascending ? 'ascending' : 'descending'}"` : ''}>
        <button type="button" data-sort="${field}">${col.label}<span class="sort-mark" aria-hidden="true">${arrow}</span></button></th>`;
    }).join('')}</tr>`;
  }

  function deltaClass(value) {
    return value > 0 ? 'positive' : value < 0 ? 'negative' : 'subtle';
  }

  function chainCell(chains) {
    if (!chains.length) return '<span class="subtle">—</span>';
    const more = chains.length > 1 ? `<span class="chain-more">+${chains.length - 1}</span>` : '';
    const title = html(chains.join(', '));
    return `<span class="chain-cell" title="${title}"><span class="chain-name">${html(chains[0])}</span>${more}</span>`;
  }

  function riskBadge(level) {
    return `<span class="risk risk-${level}">${level}</span>`;
  }

  function renderRows(rows, live) {
    if (focusedSlug === null || !rows.some(row => row.slug === focusedSlug)) focusedSlug = rows[0]?.slug ?? null;
    body.innerHTML = rows.map(row => {
      const flag = row.watchlist ? '<span class="watchlist-badge">Watchlist</span>' : '';
      const label = `<span class="protocol-label" title="${html(row.name)}"><span class="protocol-name">${html(row.name)}</span>${flag}</span>`;
      const categoryName = html(row.category ?? 'Uncategorized');
      const rowAttributes = live ? '' : ` data-slug="${html(row.slug)}" tabindex="${row.slug === focusedSlug ? '0' : '-1'}" aria-keyshortcuts="Enter ArrowUp ArrowDown"`;
      const rank = live ? '' : `<td class="numeric rank-cell">${String(row.rank).padStart(2, '0')}</td>`;
      const value = live
        ? `<td class="numeric" title="${money(row.mcap_usd)}">${compact(row.mcap_usd)}</td>`
        : `<td class="numeric implied-cell" title="${money(row.implied_value_usd)}">${compact(row.implied_value_usd)}</td><td>${riskBadge(row.risk_level)}</td>`;
      return `<tr${rowAttributes}>${rank}
        <td>${label}</td>
        <td class="subtle" title="${categoryName}"><span class="category-name">${categoryName}</span></td>
        <td>${chainCell(row.chains)}</td>
        <td class="numeric" title="${money(row.tvl_usd)}">${compact(row.tvl_usd)}</td>
        <td class="numeric ${deltaClass(row.change_7d)}">${growth(row.change_7d)}</td>
        <td class="numeric subtle">${age(row.age_days)}</td>
        ${value}</tr>`;
    }).join('');
  }

  function renderChart(rows) {
    const leaders = [...rows].sort((a, b) => a.rank - b.rank).slice(0, 10);
    const maximum = leaders[0]?.implied_value_usd ?? 1;
    const chartRow = row => `<div class="chart-row">
      <span class="chart-rank">${String(row.rank).padStart(2, '0')}</span>
      <button type="button" class="chart-name" data-chart-slug="${html(row.slug)}"
        title="${html(row.name)} · ${money(row.implied_value_usd)}" aria-label="Rank ${row.rank}, ${html(row.name)}, ${money(row.implied_value_usd)}. Open details.">${html(row.name)}</button>
      <div class="chart-track" aria-hidden="true"><div class="chart-fill" style="width:${row.implied_value_usd / maximum * 100}%"></div></div>
      <span class="chart-value">${compact(row.implied_value_usd)}</span>
    </div>`;
    el('chart').innerHTML = [leaders.slice(0, 5), leaders.slice(5)].map(group =>
      `<div class="chart-column">${group.map(chartRow).join('')}</div>`,
    ).join('');
  }

  function render() {
    const live = state.view === 'live';
    const fields = live ? liveFields : rankedFields;
    const term = search.value.trim().toLowerCase();
    const base = viewRows();
    const rows = base.filter(row => matches(row, term)).sort(compare);
    for (const button of viewButtons) button.setAttribute('aria-pressed', button.dataset.view === state.view);
    el('result-count').textContent = `${rows.length} of ${base.length} protocols`;
    el('protocol-table').classList.toggle('live-table', live);
    el('reference-note').hidden = !live;
    el('empty-state').hidden = rows.length > 0;
    el('chart-panel').hidden = live || !rows.length;
    updateSort(fields);
    renderHead(fields);
    renderRows(rows, live);
    if (!live) renderChart(rows);
  }

  function switchView(view) {
    if (view === state.view) return;
    if (view === 'live') {
      rankedSort = { field: state.field, ascending: state.ascending };
      Object.assign(state, { field: 'mcap_usd', ascending: false });
    } else if (state.view === 'live') {
      Object.assign(state, rankedSort);
    }
    state.view = view;
    updateFilters();
    render();
  }

  function setSort(field, toggle = false) {
    state.ascending = toggle && state.field === field ? !state.ascending : Boolean(columns[field].ascending);
    state.field = field;
    render();
  }

  function renderBreakdown(row) {
    const base = row.tvl_usd * row.category_multiple;
    const afterGrowth = base * row.growth_multiplier;
    const afterMaturity = afterGrowth * row.maturity_multiplier;
    const afterBreadth = afterMaturity * row.breadth_multiplier;
    const max = Math.max(base, afterGrowth, afterMaturity, afterBreadth);
    const items = [
      ['TVL × category', row.category_multiple, base],
      ['7-day growth', row.growth_multiplier, afterGrowth],
      ['Listing age', row.maturity_multiplier, afterMaturity],
      ['Chain breadth', row.breadth_multiplier, afterBreadth],
    ];
    const ref = row.model_inputs;
    const comparison = ref.category_comparables
      ? `${ref.category_comparables} category ${ref.category_comparables === 1 ? 'comparable' : 'comparables'}`
      : `global fallback, ${ref.global_comparables} comparables`;
    const bounded = ref.category_median !== row.category_multiple
      ? `, limited to ${multiple(row.category_multiple)}`
      : '';
    const inputNotes = [
      `Peer median ${multiple(ref.category_median)} (${comparison})${bounded}.`,
      row.change_7d === null ? 'Missing 7-day change uses a neutral factor.' : '',
      row.change_7d !== null && row.change_7d !== ref.growth_pct_used ? `Growth input limited to ${growth(ref.growth_pct_used)}.` : '',
      row.age_days === null ? 'Missing age uses a neutral factor.' : '',
      Math.round(row.raw_value_usd) !== row.implied_value_usd ? 'Ranked value includes a dollar adjustment for ties.' : '',
    ].filter(Boolean).join(' ');

    return `<div class="breakdown">
      ${items.map(([name, multiplier, value]) => `<div class="factor">
        <span>${name}</span>
        <div class="chart-track" aria-hidden="true"><div class="chart-fill" style="width:${value / max * 100}%"></div></div>
        <span class="factor-multiple">${multiple(multiplier)}</span>
        <span class="chart-value" title="${money(value)}">${compact(value)}</span>
      </div>`).join('')}
      <p class="comparable-note">${inputNotes}</p>
    </div>`;
  }

  function openDetails(slug, trigger) {
    const row = bySlug.get(slug);
    if (!row) return;
    returnFocus = trigger ?? null;
    const chains = row.chains.length ? row.chains.join(', ') : 'Chain unreported';
    const signals = row.risk_signals.length ? row.risk_signals : ['No model flags triggered'];
    el('drawer-rank').textContent = `Rank ${String(row.rank).padStart(2, '0')} of ${data.board_size}${row.watchlist ? ' · Watchlist' : ''}`;
    detail.innerHTML = `
      <h2 id="drawer-title">${html(row.name)}</h2>
      <p class="drawer-subtitle">${html(row.category ?? 'Uncategorized')} · ${html(chains)}</p>
      <dl class="detail-stats">
        <div><dt>TVL</dt><dd title="${money(row.tvl_usd)}">${compact(row.tvl_usd)}</dd></div>
        <div><dt>7d change</dt><dd class="${deltaClass(row.change_7d)}">${growth(row.change_7d)}</dd></div>
        <div><dt>Listing age</dt><dd>${age(row.age_days)}</dd></div>
        <div class="implied-cell"><dt>Implied value</dt><dd title="${money(row.implied_value_usd)}">${compact(row.implied_value_usd)}</dd></div>
      </dl>
      <section class="detail-section" aria-labelledby="breakdown-title">
        <h3 id="breakdown-title">Implied-value breakdown</h3>
        ${renderBreakdown(row)}
      </section>
      <section class="detail-section" aria-labelledby="risk-title">
        <h3 id="risk-title" class="risk-heading">Risk signals ${riskBadge(row.risk_level)}</h3>
        <ul class="risk-signals">${signals.map(signal => `<li>${html(signal)}</li>`).join('')}</ul>
      </section>
      <section class="detail-section" aria-labelledby="farm-title">
        <div class="farm-heading"><h3 id="farm-title">Farm plan</h3><span class="method-note">Estimated budgets · confirm terms in the app</span></div>
        <ol class="farm-steps">${row.farm_steps.map(step => `<li><div>
          <p>${html(step.action)}</p>
          <div class="step-meta"><span><b>Cost</b>${html(step.cost)}</span><span><b>Time</b>${html(step.time)}</span></div>
        </div></li>`).join('')}</ol>
      </section>
      <p class="claim-note">Implied value is this radar's own estimate, not a prediction that a token launches.</p>`;
    if (!drawer.open) drawer.showModal();
    drawer.scrollTop = 0;
  }

  function focusRow(row) {
    if (!row?.dataset.slug) return;
    body.querySelector('[tabindex="0"]')?.setAttribute('tabindex', '-1');
    row.tabIndex = 0;
    focusedSlug = row.dataset.slug;
    row.focus();
  }

  for (const button of viewButtons) button.addEventListener('click', () => switchView(button.dataset.view));
  el('filters').addEventListener('submit', event => event.preventDefault());
  search.addEventListener('input', render);
  for (const control of [category, chain, minTvl]) control.addEventListener('change', render);
  sort.addEventListener('change', () => setSort(sort.value));
  el('clear-filters').addEventListener('click', () => {
    search.value = category.value = chain.value = '';
    minTvl.value = '0';
    render();
    search.focus();
  });
  head.addEventListener('click', event => {
    const button = event.target.closest('[data-sort]');
    if (!button) return;
    const field = button.dataset.sort;
    setSort(field, true);
    head.querySelector(`[data-sort="${field}"]`).focus({ preventScroll: true });
  });
  body.addEventListener('click', event => {
    const row = event.target.closest('tr[data-slug]');
    if (!row) return;
    focusRow(row);
    openDetails(row.dataset.slug, row);
  });
  body.addEventListener('keydown', event => {
    const row = event.target.closest('tr[data-slug]');
    if (!row) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      openDetails(row.dataset.slug, row);
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      focusRow(event.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling);
    }
  });
  el('chart').addEventListener('click', event => {
    const button = event.target.closest('[data-chart-slug]');
    if (button) openDetails(button.dataset.chartSlug, button);
  });
  el('close-drawer').addEventListener('click', () => drawer.close());
  drawer.addEventListener('click', event => {
    const rect = drawer.getBoundingClientRect();
    if (event.target === drawer && event.clientX < rect.left) drawer.close();
  });
  drawer.addEventListener('close', () => {
    returnFocus?.focus({ preventScroll: true });
    returnFocus = null;
  });
  document.addEventListener('keydown', event => {
    if (event.key !== '/' || drawer.open || event.ctrlKey || event.altKey || event.metaKey ||
        event.target.closest?.('input, select, textarea, [contenteditable]')) return;
    event.preventDefault();
    search.focus();
  });

  setSnapshot();
  el('filters').reset();
  updateFilters();
  render();
  if (query.get('shot') === 'detail' && data.rows.length) {
    const slug = query.get('slug');
    openDetails(bySlug.has(slug) ? slug : data.rows[0].slug);
  }
  window.__shotReady = true;
})();
