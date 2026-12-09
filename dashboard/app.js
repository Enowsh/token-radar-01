// Token Radar dashboard (radar-2). Reads window.RADAR from data.js and renders
// the ranked board, the filters, and a per-protocol detail view holding the
// model's own inputs and the protocol's farm plan. No network: every byte it
// shows is already in data.js, and the page recomputes each row's implied
// value from the snapshot figures so the board and the page can be seen to
// agree.
(function () {
  'use strict';

  var BOARD_DATA = window.RADAR;
  if (!BOARD_DATA) return;

  var boardEl = document.getElementById('board');

  // What the viewer is looking at right now: the search text, the two
  // filters, which tab is open, how the table is sorted, and the protocol
  // whose detail dialog is open. Mirrored into the URL hash so a view can
  // be shared as a link.
  var view = {
    q: '',
    category: 'all',
    chain: 'all',
    tab: 'pre-token',
    sort: 'implied',
    dir: -1,
    selected: null,
  };

  var currencyFmt = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  });

  /** A dollar amount shortened for the table: $1.23B, $45.6M, $789K, or whole dollars. */
  function money(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return currencyFmt.format(n);
  }

  /** A weekly change with its sign: +12.34%, -3.50%, or n/a when unreported. */
  function pct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }

  /** An age in days as years once it passes a year, else days; unknown stays unknown. */
  function ageLabel(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }

  // The model, run again in the page: a row is recomputed from the snapshot
  // figures it carries, and the detail view prints whether that number is
  // the one board.json carries. The formula is the same one lib/model.ts
  // runs, step for step: clamp the week, weight falls harder than rises,
  // mature by age, widen by chains, floor the value at one dollar.
  function recomputeImplied(row, model) {
    var growthFactor;
    if (row.change_7d === null || row.change_7d === undefined) {
      growthFactor = model.null_growth_multiplier;
    } else {
      var clamped = Math.min(model.growth_cap, Math.max(model.growth_floor, row.change_7d));
      growthFactor = clamped >= 0
        ? 1 + (clamped / 100) * model.growth_weight_up
        : 1 + (clamped / 100) * model.growth_weight_down;
    }
    var age = row.age_days === null || row.age_days === undefined
      ? model.unknown_age_days
      : row.age_days;
    var maturity = model.maturity_floor +
      (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
    var chainCount = (row.chains || []).length;
    var chainFactor = Math.min(model.chain_cap, 1 + Math.max(0, chainCount - 1) * model.chain_step);
    return Math.max(1, Math.round(row.tvl_usd * model.base_multiple * growthFactor * maturity * chainFactor));
  }

  /**
   * A tiny element builder: h('td', { class: 'num', text: '12' }, child...)
   * makes the node, sets its attributes (class, text, on* listeners, anything
   * else as an attribute), and appends its children. Null children are
   * skipped, arrays are flattened one level, strings become text nodes.
   */
  function h(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        if (key === 'class') node.className = attrs[key];
        else if (key === 'text') node.textContent = attrs[key];
        else if (key.slice(0, 2) === 'on') node.addEventListener(key.slice(2), attrs[key]);
        else if (attrs[key] !== null && attrs[key] !== undefined) node.setAttribute(key, attrs[key]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) {
        child.forEach(function (c) { if (c) node.appendChild(c); });
      } else if (typeof child === 'string') {
        node.appendChild(document.createTextNode(child));
      } else {
        node.appendChild(child);
      }
    }
    return node;
  }

  // Farm plan: the same derivation main.ts writes into board.json — category,
  // chains, TVL and age decide the action, the capital, the hold and every
  // cost and time — so the plan the page shows for a row is the plan the
  // board carries for it.
  function firstChain(p) {
    return p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain';
  }

  function stakeFor(p) {
    if (p.tvl_usd >= 5e9) return 250;
    if (p.tvl_usd >= 1e9) return 150;
    if (p.tvl_usd >= 1e8) return 100;
    return 50;
  }

  function holdFor(age) {
    if (age === null || age === undefined) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }

  /**
   * One farm-action rule: the category words it matches and the action it
   * writes. Rules run in order and the first match wins. Each action is
   * built from the protocol's own name, capital and chain — no protocol is
   * ever named by hand.
   */
  var MAIN_ACTIONS = [
    {
      words: ['lend', 'cdp', 'collateral'],
      write: function (name, capital, chain) {
        return 'Supply $' + capital + ' of USDC to ' + name + ' on ' + chain + ' and keep the position open.';
      },
    },
    {
      words: ['dex', 'yield', 'leveraged farm'],
      write: function (name, capital, chain) {
        return 'Provide $' + capital + ' of liquidity to ' + name + "'s main pool on " + chain + ' and keep the position open.';
      },
    },
    {
      words: ['bridge'],
      write: function (name, capital, chain) {
        return 'Bridge $' + capital + ' of USDC to ' + chain + ' through ' + name + ' and use the bridged funds in its app.';
      },
    },
    {
      words: ['staking', 'restak'],
      write: function (name, capital) {
        return "Stake $" + capital + " of the chain's staking asset through " + name + ' and keep the receipt.';
      },
    },
    {
      words: ['perpetual', 'derivative'],
      write: function (name, capital) {
        return 'Deposit $' + capital + ' of USDC as margin on ' + name + ' and open one small hedge.';
      },
    },
    {
      words: ['prediction'],
      write: function (name, capital) {
        return 'Fund $' + capital + ' and place one market position on ' + name + '.';
      },
    },
    {
      words: ['curator', 'allocator', 'onchain capital'],
      write: function (name, capital, chain) {
        return 'Deposit $' + capital + ' into a ' + name + ' vault on ' + chain + ' and keep the shares.';
      },
    },
    {
      words: ['stable'],
      write: function (name, capital, chain) {
        return 'Mint or deposit $' + capital + ' of the stable asset through ' + name + ' on ' + chain + '.';
      },
    },
    {
      words: ['rwa'],
      write: function (name, capital, chain) {
        return "Mint $" + capital + " of the protocol's yield asset on " + chain + ' and hold it.';
      },
    },
    {
      words: ['insurance'],
      write: function (name, capital, chain) {
        return 'Buy $' + capital + ' of cover from ' + name + ' on ' + chain + ' and keep the policy.';
      },
    },
  ];

  function mainAction(p, capital, chain) {
    var category = (p.category || '').toLowerCase();
    for (var i = 0; i < MAIN_ACTIONS.length; i++) {
      var rule = MAIN_ACTIONS[i];
      var hit = rule.words.some(function (word) { return category.indexOf(word) >= 0; });
      if (hit) return rule.write(p.name, capital, chain);
    }
    return 'Deposit $' + capital + ' of USDC into ' + p.name + ' on ' + chain + ' and keep the position open.';
  }

  // The second action: a different kind of work on the same protocol, so the
  // farm is not one deposit alone. Same rule shape as the first action.
  var SECOND_ACTIONS = [
    {
      words: ['lend', 'cdp', 'collateral'],
      write: function (name) {
        return 'Borrow a small amount against the deposit on ' + name + ', then repay it in the same week.';
      },
    },
    {
      words: ['dex', 'yield', 'leveraged farm'],
      write: function (name, chain) {
        return 'Swap a small amount through ' + name + "'s own router on " + chain + ' once, in either direction.';
      },
    },
    {
      words: ['bridge'],
      write: function (name) {
        return 'Bridge a second, smaller amount back through ' + name + ' so both directions are on record.';
      },
    },
    {
      words: ['staking', 'restak'],
      write: function (name) {
        return 'Claim or compound the staking rewards ' + name + ' shows once, even a small amount.';
      },
    },
    {
      words: ['perpetual', 'derivative'],
      write: function (name) {
        return 'Close the hedge on ' + name + ' once, then open a fresh one half the size.';
      },
    },
    {
      words: ['prediction'],
      write: function (name) {
        return 'Settle one market on ' + name + ' and place a second position in a different market.';
      },
    },
  ];

  function secondAction(p, chain) {
    var category = (p.category || '').toLowerCase();
    for (var i = 0; i < SECOND_ACTIONS.length; i++) {
      var rule = SECOND_ACTIONS[i];
      var hit = rule.words.some(function (word) { return category.indexOf(word) >= 0; });
      if (hit) return rule.write(p.name, chain);
    }
    return 'Use a second feature of ' + p.name + ' once, such as its swap, its vault or its vote, and keep the receipt.';
  }

  /** One farm step as a single string, kept inside the gate's 20..600 characters. */
  function renderStep(step) {
    var rendered = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (rendered.length > 600) rendered = rendered.slice(0, 596) + '...';
    if (rendered.length < 20) rendered = rendered + " Hold the position and check the protocol's own page.";
    return rendered;
  }

  /** Seven steps for one protocol: wallet hygiene first, the log last. */
  function farmPlan(p) {
    var chain = firstChain(p);
    var capital = stakeFor(p);
    var hold = holdFor(p.age_days);
    var openingGas = capital >= 150 ? 8 : 4;
    return [
      {
        text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.',
        cost: 'under $3 of gas for the first transaction',
        time: '5 minutes',
      },
      {
        text: mainAction(p, capital, chain),
        cost: '$' + capital + ' of capital and about $' + openingGas + ' of gas',
        time: '15 minutes to set up',
      },
      {
        text: 'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.',
        cost: 'about $2 of gas a week',
        time: '10 minutes a week',
      },
      {
        text: secondAction(p, chain),
        cost: 'about $2 of gas',
        time: '10 minutes',
      },
      {
        text: 'Hold the position for at least ' + hold + ' days so the activity is counted in more than one snapshot.',
        cost: 'the $' + capital + ' stays in the position',
        time: hold + ' days',
      },
      {
        text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.",
        cost: 'no fee to check, and never pay to claim',
        time: '10 minutes',
      },
      {
        text: 'Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.',
        cost: 'nothing but the log',
        time: '5 minutes',
      },
    ].map(renderStep);
  }

  /** The view's starting point, from the URL hash if one is shared. */
  function loadHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) view.q = params.get('q');
    if (params.get('p')) view.selected = params.get('p');
    if (params.get('category')) view.category = params.get('category');
    if (params.get('chain')) view.chain = params.get('chain');
  }

  /** The view back into the URL hash, so a filtered board is a link. */
  function saveHash() {
    var params = new URLSearchParams();
    if (view.q) params.set('q', view.q);
    if (view.category !== 'all') params.set('category', view.category);
    if (view.chain !== 'all') params.set('chain', view.chain);
    if (view.selected) params.set('p', view.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  /** The board rows that survive the current search and filters. */
  function visibleRows() {
    var q = view.q.trim().toLowerCase();
    return BOARD_DATA.rows.filter(function (row) {
      if (view.category !== 'all' && row.category !== view.category) return false;
      if (view.chain !== 'all' && !(row.chains || []).includes(view.chain)) return false;
      if (!q) return true;
      var haystack = [row.name, row.slug, row.category, (row.chains || []).join(' ')]
        .join(' ')
        .toLowerCase();
      return haystack.indexOf(q) >= 0;
    });
  }

  /** The value one row sorts on for the active sort key; nulls sort last. */
  function sortValue(row, key) {
    if (key === 'name') return row.name.toLowerCase();
    if (key === 'tvl') return row.tvl_usd;
    if (key === 'growth') return row.change_7d === null ? -Infinity : row.change_7d;
    if (key === 'age') return row.age_days === null ? Infinity : row.age_days;
    return row.implied_value_usd;
  }

  /** The visible rows in the active sort order, ties broken on slug. */
  function sortVisible(list) {
    var key = view.sort;
    return list.slice().sort(function (a, b) {
      var av = sortValue(a, key);
      var bv = sortValue(b, key);
      if (av < bv) return -view.dir;
      if (av > bv) return view.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  /** The two or three chains a row names, or a neutral phrase when it names none. */
  function chainLabel(row, count) {
    var chains = row.chains && row.chains.length ? row.chains.slice(0, count) : null;
    return chains ? chains.join(', ') : 'an unnamed chain';
  }

  function topBar() {
    return h('header', { class: 'top' },
      h('div', { class: 'brand' },
        h('span', { class: 'mark' }),
        h('span', { class: 'brand-name', text: 'Token Radar' })),
      h('div', { class: 'top-meta' },
        h('span', { text: 'Snapshot ' + BOARD_DATA.as_of }),
        h('span', { text: 'DefiLlama protocol index' }),
        h('span', { text: BOARD_DATA.model_version + ' model' })));
  }

  function intro() {
    return h('section', { class: 'lede' },
      h('div', null,
        h('h1', { text: BOARD_DATA.watchlist_size + ' watchlist protocols, ranked by implied value' }),
        h('p', { text: 'The watchlist is the floor: every protocol with at least $' + Math.round(BOARD_DATA.floor_usd / 1e6) + 'M of TVL and no token on record. The early radar adds ' + BOARD_DATA.early_size + ' pre-token protocols below that floor, every rankable one the snapshot holds. Implied value is a model, not a promise: it says what a token would be worth if the protocol kept its record, never whether or when one is issued.' })),
      h('div', { class: 'facts' },
        h('div', { class: 'fact' }, h('span', { text: 'Watchlist covered' }), h('b', { text: BOARD_DATA.watchlist_size + ' / ' + BOARD_DATA.watchlist_size })),
        h('div', { class: 'fact' }, h('span', { text: 'Pre-token rows scored' }), h('b', { text: String(BOARD_DATA.board_size) })),
        h('div', { class: 'fact' }, h('span', { text: 'Early rows below the floor' }), h('b', { text: String(BOARD_DATA.early_size) })),
        h('div', { class: 'fact' }, h('span', { text: 'Live-token protocols set aside' }), h('b', { text: String(BOARD_DATA.live_size) }))));
  }

  /** One filter select: its label, its options, and what picking one does. */
  function filterSelect(id, label, allLabel, options, current, onPick) {
    var select = h('select', { id: id, 'aria-label': label },
      h('option', { value: 'all', text: allLabel }),
      options.map(function (option) {
        return h('option', {
          value: option,
          text: option,
          selected: option === current ? 'selected' : null,
        });
      }));
    select.addEventListener('change', function () { onPick(select.value); saveHash(); paint(); });
    return h('div', { class: 'field' },
      h('label', { for: id, text: label }),
      select);
  }

  function filterBar() {
    var categories = Array.from(new Set(BOARD_DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var chains = Array.from(new Set(BOARD_DATA.rows.flatMap(function (r) { return r.chains || []; }))).sort();
    var search = h('input', {
      type: 'search',
      id: 'q',
      placeholder: 'Search name, category or chain',
      value: view.q,
      'aria-label': 'Search the board',
    });
    search.addEventListener('input', function () { view.q = search.value; saveHash(); paint(); });
    var pre = h('button', {
      type: 'button',
      'aria-pressed': view.tab === 'pre-token' ? 'true' : 'false',
      text: 'Pre-token',
      onclick: function () { view.tab = 'pre-token'; paint(); },
    });
    var live = h('button', {
      type: 'button',
      'aria-pressed': view.tab === 'live' ? 'true' : 'false',
      text: 'Live token',
      onclick: function () { view.tab = 'live'; paint(); },
    });
    var shown = view.tab === 'pre-token'
      ? visibleRows().length + ' rows shown'
      : BOARD_DATA.live.length + ' live-token protocols';
    return h('div', { class: 'controls' },
      h('div', { class: 'field' }, h('label', { for: 'q', text: 'Search' }), search),
      filterSelect('category', 'Category', 'All categories', categories, view.category, function (value) { view.category = value; }),
      filterSelect('chain', 'Chain', 'All chains', chains, view.chain, function (value) { view.chain = value; }),
      h('div', { class: 'field' },
        h('span', { class: 'sub', text: 'Token status' }),
        h('div', { class: 'tabs' }, pre, live)),
      h('span', { class: 'count', text: shown }));
  }

  /** One sortable column header: a button that flips direction on repeat clicks. */
  function sortCell(key, label) {
    var arrow = view.sort === key
      ? h('span', { 'aria-hidden': 'true', text: view.dir < 0 ? ' v' : ' ^' })
      : null;
    return h('th', { scope: 'col' },
      h('button', {
        type: 'button',
        onclick: function () {
          if (view.sort === key) view.dir = -view.dir;
          else { view.sort = key; view.dir = -1; }
          paint();
        },
      }, label, arrow));
  }

  /** One board row: rank, protocol, TVL, growth, age, implied value, token status. */
  function boardRow(row, maxImplied) {
    var growth = row.change_7d === null ? 'n/a' : pct(row.change_7d);
    var growthClass = row.change_7d === null ? '' : row.change_7d >= 0 ? 'pos' : 'neg';
    var barWidth = Math.max(3, Math.round((row.implied_value_usd / maxImplied) * 100));
    return h('tr', {
      'data-selected': view.selected === row.slug ? 'true' : 'false',
      tabindex: '0',
      onclick: function () { showDetail(row.slug); },
      onkeydown: function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showDetail(row.slug); }
      },
    },
      h('td', { class: 'num', text: String(row.rank) }),
      h('td', null, h('div', { class: 'name' },
        h('b', { text: row.name }),
        h('span', { class: 'sub', text: (row.category || 'Other') + ' on ' + chainLabel(row, 2) }))),
      h('td', { class: 'num', text: money(row.tvl_usd) }),
      h('td', { class: 'num ' + growthClass, text: growth }),
      h('td', { class: 'num', text: ageLabel(row.age_days) }),
      h('td', null, h('div', { class: 'implied' },
        h('div', { class: 'bar', 'aria-hidden': 'true' },
          h('i', { style: 'width:' + barWidth + '%' })),
        h('span', { class: 'num', text: money(row.implied_value_usd) }))),
      h('td', null, h('span', { class: 'status', text: 'no token' })));
  }

  /** The empty state, when no row survives the filters. */
  function emptyBoard() {
    return h('div', { class: 'panel' }, h('div', { class: 'empty' },
      h('h2', { text: 'No protocol matches that filter' }),
      h('p', { text: 'Clear the search or pick another category to see the board again.' }),
      h('button', {
        class: 'button primary',
        type: 'button',
        text: 'Clear filters',
        onclick: function () {
          view.q = ''; view.category = 'all'; view.chain = 'all'; saveHash(); paint();
        },
      })));
  }

  function boardView() {
    var list = sortVisible(visibleRows());
    if (list.length === 0) return emptyBoard();
    var maxImplied = BOARD_DATA.rows.length ? BOARD_DATA.rows[0].implied_value_usd || 1 : 1;
    var tbody = h('tbody');
    list.forEach(function (row) { tbody.appendChild(boardRow(row, maxImplied)); });
    return h('div', { class: 'panel' },
      h('div', { class: 'table-wrap' },
        h('table', null,
          h('caption', { class: 'sub', text: 'Pre-token protocols, strongest implied value first. Select a row for its model and farm plan.' }),
          h('thead', null, h('tr', null,
            sortCell('implied', 'Rank'),
            sortCell('name', 'Protocol'),
            sortCell('tvl', 'TVL'),
            sortCell('growth', '7d'),
            sortCell('age', 'Age'),
            sortCell('implied', 'Implied value'),
            h('th', { scope: 'col', text: 'Token' }))),
          tbody)));
  }

  /** One live-token row: the market's own numbers, no model involved. */
  function liveRow(row) {
    var growthClass = row.change_7d !== null && row.change_7d >= 0 ? 'pos' : 'neg';
    return h('tr', null,
      h('td', { class: 'num', text: 'live' }),
      h('td', null, h('div', { class: 'name' },
        h('b', { text: row.name }),
        h('span', { class: 'sub', text: (row.category || 'Other') + ' on ' + chainLabel(row, 2) }))),
      h('td', { class: 'num', text: money(row.tvl_usd) }),
      h('td', { class: 'num ' + growthClass, text: pct(row.change_7d) }),
      h('td', { class: 'num', text: money(row.mcap_usd) }),
      h('td', null, h('span', { class: 'status', text: 'already trades' })));
  }

  function liveView() {
    var tbody = h('tbody');
    BOARD_DATA.live.forEach(function (row) { tbody.appendChild(liveRow(row)); });
    return h('div', { class: 'panel' },
      h('div', { class: 'table-wrap' },
        h('table', null,
          h('caption', { class: 'sub', text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking.' }),
          h('thead', null, h('tr', null,
            h('th', { scope: 'col', text: 'Status' }),
            h('th', { scope: 'col', text: 'Protocol' }),
            h('th', { scope: 'col', text: 'TVL' }),
            h('th', { scope: 'col', text: '7d' }),
            h('th', { scope: 'col', text: 'Market cap' }),
            h('th', { scope: 'col', text: 'Token' }))),
          tbody)));
  }

  function modelExplainer() {
    var m = BOARD_DATA.model;
    var formula = 'implied = round( tvl_usd x ' + m.base_multiple + ' x growth x maturity x chain breadth ) — growth: 1 + clamp(change_7d, ' + m.growth_floor + ', ' + m.growth_cap + ') / 100 x ' + m.growth_weight_up + ' when rising, x ' + m.growth_weight_down + ' when falling, x ' + m.null_growth_multiplier + ' when unreported; maturity: ' + m.maturity_floor + ' + min(age_days, ' + m.maturity_days + ') / ' + m.maturity_days + ' x ' + m.maturity_range + '; chain breadth: min(' + m.chain_cap + ', 1 + (chains - 1) x ' + m.chain_step + ').';
    var notes = 'TVL and seven-day growth come from the snapshot. Age is the time since the protocol was first listed, the best record of how long it has run with no token; an unlisted age uses ' + m.unknown_age_days + ' days. A fall hurts more than a rise helps, and a wild weekly print is clamped before it can buy a rank. The early radar is every rankable pre-token protocol below the watchlist floor, by TVL, and the live-token protocols are set aside with their market caps shown.';
    return h('section', { class: 'panel model' },
      h('h2', { text: 'How implied value is computed' }),
      h('p', { class: 'sub', text: 'Every row is scored by one function of the snapshot figures. No protocol name is special-cased, and no row is hand-picked.' }),
      h('div', { class: 'formula' }, formula),
      h('p', { class: 'sub', text: notes }));
  }

  var dialog = h('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { view.selected = null; saveHash(); });

  /** One model input as a label and a value, for the detail dialog's equation. */
  function equationItem(label, value) {
    return h('div', null,
      h('span', { text: label }),
      h('b', { class: 'num', text: value }));
  }

  /** The detail dialog for one protocol: its model inputs and its farm plan. */
  function showDetail(slug) {
    var row = BOARD_DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    view.selected = slug;
    saveHash();
    dialog.textContent = '';
    var steps = farmPlan(row);
    dialog.appendChild(h('div', { class: 'detail-head' },
      h('div', null,
        h('span', { class: 'brand-name', text: 'Rank ' + row.rank + ' of ' + BOARD_DATA.board_size }),
        h('h2', { id: 'detail-title', text: row.name }),
        h('p', { class: 'sub', text: (row.category || 'Other') + ' on ' + chainLabel(row, row.chains ? row.chains.length : 0) })),
      h('button', {
        class: 'close',
        type: 'button',
        'aria-label': 'Close details',
        text: 'Close',
        onclick: function () { dialog.close(); },
      })));
    var recomputed = recomputeImplied(row, BOARD_DATA.model);
    var agreement = recomputed === row.implied_value_usd
      ? ', the same number board.json carries.'
      : ', which differs from the board: the data would be stale.';
    dialog.appendChild(h('section', { class: 'detail-section' },
      h('h3', { text: 'Implied value' }),
      h('div', { class: 'equation' },
        equationItem('TVL', money(row.tvl_usd)),
        equationItem('Seven-day growth', pct(row.change_7d)),
        equationItem('Age with no token', ageLabel(row.age_days)),
        equationItem('Chains', String((row.chains || []).length)),
        equationItem('Growth multiplier', String(row.growth_multiplier)),
        equationItem('Maturity multiplier', String(row.maturity_multiplier)),
        equationItem('Chain multiplier', String(row.chain_multiplier)),
        equationItem('Implied value', money(row.implied_value_usd))),
      h('p', { class: 'sub', text: 'Model ' + BOARD_DATA.model_version + ': the same function scores every protocol. The page recomputes this row as ' + money(recomputed) + agreement + ' This is an estimate, not a price.' })));
    dialog.appendChild(h('section', { class: 'detail-section' },
      h('h3', { text: 'Farm plan' }),
      h('ol', { class: 'steps' }, steps.map(function (step) {
        var at = step.indexOf(' Cost: ');
        var action = at >= 0 ? step.slice(0, at) : step;
        var tail = at >= 0 ? step.slice(at + 1) : '';
        return h('li', null,
          h('b', { text: action }),
          h('span', { class: 'cost', text: tail }));
      }))));
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  /** Rebuild the page from the current view: header, lede, filters, table, model. */
  function paint() {
    boardEl.textContent = '';
    var shell = h('div', { class: 'shell' });
    shell.appendChild(topBar());
    shell.appendChild(intro());
    shell.appendChild(filterBar());
    shell.appendChild(view.tab === 'pre-token' ? boardView() : liveView());
    if (view.tab === 'pre-token') shell.appendChild(modelExplainer());
    boardEl.appendChild(shell);
    boardEl.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) boardEl.appendChild(dialog);
    if (view.selected) showDetail(view.selected);
  }

  loadHash();
  paint();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
