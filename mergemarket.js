/* Merge Market — vanilla JS, session-only state.
   Grid of goods; drag one good onto an identical neighbour to merge it into the next tier.
   Merges cascade automatically, and the whole chain of a single move is a "combo". */

(function () {
  'use strict';

  /* ---------- tuning ---------- */

  const COLS = 5;
  const ROWS = 8;
  const START_ROWS = 4;
  const CELLS = COLS * ROWS;

  const SPAWN_CD = 1500;              // ms between spawns
  const EXPAND_COSTS = [200, 500, 1000, 2000];
  const BROOM_UNIT = 8;               // broom cost = 8 coins per unlocked cell
  const BROOM_SWEEP = 3;              // items removed per broom use
  const CHAIN_COST = 1200;
  const ORDER_MIN = 20000;
  const ORDER_MAX = 30000;
  const FIRST_ORDER = 8000;
  const ORDER_RANGE = 3;              // orders ask within the top N tiers reached
  const MERGE_STEP = 150;             // slide animation length
  const CASCADE_GAP = 110;            // pause between cascaded merges
  const CASCADE_MAX = 40;             // safety net, never hit in normal play
  const SAVE_KEY = 'mergemarket-save-v1';

  /* ---------- state ---------- */

  const S = {
    cells: new Array(CELLS).fill(null),
    unlockedRows: START_ROWS,
    coins: 0,
    expansions: 0,
    chains: ['harvest'],
    maxTier: { harvest: 0, craft: 0 },
    orders: [null, null, null],
    nextOrderAt: 0,
    busy: false,
    cooling: false
  };

  /* ---------- dom ---------- */

  const $ = (sel) => document.querySelector(sel);
  const boardEl = $('#board');
  const cellsEl = $('#cells');
  const itemsEl = $('#items');
  const fxEl = $('#fx');
  const bannerEl = $('#banner');
  const coinsEl = $('#coins');
  const coinValueEl = $('#coin-value');
  const ordersEl = $('#orders');
  const spawnBtn = $('#spawn-btn');
  const spawnLabel = $('#spawn-label');
  const shopBtn = $('#shop-btn');
  const shopEl = $('#shop');
  const shopListEl = $('#shop-list');
  const dragLayer = $('#drag-layer');

  const stageEl = $('#stage');
  const cellEls = [];

  /* The board is sized in px from the space the stage really has, so the status bar,
     the safe areas and the Android nav bar can never push it out of view. */
  function sizeBoard() {
    const r = stageEl.getBoundingClientRect();
    const w = r.width - 16;
    const h = r.height - 16;
    if (w <= 0 || h <= 0) return;
    const width = Math.floor(Math.min(w, h * COLS / ROWS));
    boardEl.style.width = width + 'px';
    boardEl.style.height = Math.floor(width * ROWS / COLS) + 'px';
  }

  /* ---------- helpers ---------- */

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
  const rowOf = (i) => Math.floor(i / COLS);
  const colOf = (i) => i % COLS;
  const isUnlocked = (i) => rowOf(i) < S.unlockedRows;

  function neighbours(i) {
    const out = [];
    const r = rowOf(i), c = colOf(i);
    if (r > 0) out.push(i - COLS);
    if (r < ROWS - 1) out.push(i + COLS);
    if (c > 0) out.push(i - 1);
    if (c < COLS - 1) out.push(i + 1);
    return out.filter(isUnlocked);
  }

  const areAdjacent = (a, b) => neighbours(a).indexOf(b) !== -1;

  function isLight(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) > 165;
  }

  /* ---------- board setup ---------- */

  function buildBoard() {
    document.documentElement.style.setProperty('--cols', COLS);
    document.documentElement.style.setProperty('--rows', ROWS);
    for (let i = 0; i < CELLS; i++) {
      const el = document.createElement('div');
      el.className = 'cell';
      cellsEl.appendChild(el);
      cellEls.push(el);
    }
    paintLocks();
  }

  function paintLocks() {
    for (let i = 0; i < CELLS; i++) {
      cellEls[i].classList.toggle('locked', !isUnlocked(i));
    }
  }

  /* ---------- items ---------- */

  let uid = 0;

  function makeItem(chain, tier, index) {
    const el = document.createElement('div');
    el.className = 'item';
    el.innerHTML = '<div class="face"><span class="tier"></span><img alt=""></div>';
    const item = { id: ++uid, chain: chain, tier: tier, index: index, el: el };
    el.__item = item;
    S.cells[index] = item;
    paintItem(item);
    placeItem(item);
    itemsEl.appendChild(el);
    return item;
  }

  function paintItem(item) {
    const info = goodInfo(item.chain, item.tier);
    const face = item.el.querySelector('.face');
    face.style.backgroundColor = info.color;
    item.el.querySelector('.tier').textContent = item.tier;
    const img = item.el.querySelector('img');
    img.src = goodSrc(item.chain, item.tier);
    img.alt = info.name;
    item.el.classList.toggle('light', isLight(info.color));
    item.el.title = info.name;
  }

  function placeItem(item) {
    item.el.style.left = (colOf(item.index) * 100 / COLS) + '%';
    item.el.style.top = (rowOf(item.index) * 100 / ROWS) + '%';
  }

  function popItem(item) {
    item.el.classList.remove('merged');
    void item.el.offsetWidth;
    item.el.classList.add('merged');
  }

  function emptyCells() {
    const out = [];
    for (let i = 0; i < CELLS; i++) if (isUnlocked(i) && !S.cells[i]) out.push(i);
    return out;
  }

  function allItems() {
    return S.cells.filter(Boolean);
  }

  function hasLegalMerge() {
    for (let i = 0; i < CELLS; i++) {
      const a = S.cells[i];
      if (!a || a.tier >= MAX_TIER) continue;
      const ns = neighbours(i);
      for (let k = 0; k < ns.length; k++) {
        const b = S.cells[ns[k]];
        if (b && b.chain === a.chain && b.tier === a.tier) return true;
      }
    }
    return false;
  }

  /* ---------- saving ---------- */

  let saveTimer = null;

  function persist(now) {
    clearTimeout(saveTimer);
    if (!now) { saveTimer = setTimeout(() => persist(true), 400); return; }
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({
        coins: S.coins,
        unlockedRows: S.unlockedRows,
        expansions: S.expansions,
        chains: S.chains,
        maxTier: S.maxTier,
        orders: S.orders,
        cells: S.cells.map((c) => (c ? [c.chain, c.tier] : null))
      }));
    } catch (e) {
      /* storage full or blocked — the game simply runs session-only */
    }
  }

  function restore() {
    let data = null;
    try { data = JSON.parse(localStorage.getItem(SAVE_KEY)); } catch (e) { return; }
    if (!data || !Array.isArray(data.cells) || data.cells.length !== CELLS) return;

    S.coins = Math.max(0, data.coins | 0);
    S.expansions = Math.min(EXPAND_COSTS.length, Math.max(0, data.expansions | 0));
    S.unlockedRows = Math.min(ROWS, START_ROWS + S.expansions);
    if (Array.isArray(data.chains)) {
      const chains = data.chains.filter((c) => CHAINS[c]);
      if (chains.length) S.chains = chains;
    }
    if (data.maxTier) {
      S.maxTier.harvest = Math.min(MAX_TIER, data.maxTier.harvest | 0);
      S.maxTier.craft = Math.min(MAX_TIER, data.maxTier.craft | 0);
    }
    if (Array.isArray(data.orders)) {
      S.orders = S.orders.map((_, i) => {
        const o = data.orders[i];
        return (o && CHAINS[o.chain] && o.tier >= 1 && o.tier <= MAX_TIER)
          ? { chain: o.chain, tier: o.tier, pay: o.tier * 20 }
          : null;
      });
    }
    data.cells.forEach((c, i) => {
      if (c && CHAINS[c[0]] && c[1] >= 1 && c[1] <= MAX_TIER && isUnlocked(i)) {
        const item = makeItem(c[0], c[1], i);
        if (item.tier > S.maxTier[item.chain]) S.maxTier[item.chain] = item.tier;
      }
    });

    coinValueEl.textContent = S.coins;
    paintLocks();
  }

  /* ---------- economy ---------- */

  function addCoins(n) {
    S.coins += n;
    coinValueEl.textContent = S.coins;
    persist();
    coinsEl.classList.remove('bump');
    void coinsEl.offsetWidth;
    coinsEl.classList.add('bump');
    updateShop();
  }

  function coinPop(index, amount) {
    const el = document.createElement('div');
    el.className = 'coin-pop';
    el.textContent = '+' + amount;
    el.style.left = ((colOf(index) + 0.5) * 100 / COLS) + '%';
    el.style.top = ((rowOf(index) + 0.5) * 100 / ROWS) + '%';
    fxEl.appendChild(el);
    setTimeout(() => el.remove(), 900);
  }

  function comboPop(index, total, count) {
    const el = document.createElement('div');
    el.className = 'combo-pop';
    el.textContent = 'Combo ×' + count + '  +' + total;
    el.style.left = ((colOf(index) + 0.5) * 100 / COLS) + '%';
    el.style.top = ((rowOf(index) + 0.5) * 100 / ROWS) + '%';
    fxEl.appendChild(el);
    setTimeout(() => el.remove(), 1150);
  }

  let bannerTimer = null;
  function showBanner(text, iconSrc) {
    bannerEl.innerHTML = '';
    if (iconSrc) {
      const img = document.createElement('img');
      img.src = iconSrc;
      img.alt = '';
      bannerEl.appendChild(img);
    }
    bannerEl.appendChild(document.createTextNode(text));
    bannerEl.classList.add('show');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => bannerEl.classList.remove('show'), 2000);
  }

  function noteTier(chain, tier) {
    if (tier <= S.maxTier[chain]) return;
    S.maxTier[chain] = tier;
    if (tier >= 2) showBanner('New good discovered: ' + goodInfo(chain, tier).name + '!', goodSrc(chain, tier));
  }

  /* ---------- spawning ---------- */

  function spawn() {
    if (S.busy || S.cooling) return;
    const free = emptyCells();
    if (!free.length) { updateSpawnButton(); return; }

    const chain = S.chains[randInt(0, S.chains.length - 1)];
    const index = free[randInt(0, free.length - 1)];
    const item = makeItem(chain, 1, index);
    item.el.classList.add('spawned');
    noteTier(chain, 1);

    S.cooling = true;
    spawnBtn.style.setProperty('--cd', SPAWN_CD + 'ms');
    spawnBtn.classList.remove('cooling');
    void spawnBtn.offsetWidth;
    spawnBtn.classList.add('cooling');
    afterBoardChange();
    setTimeout(() => {
      S.cooling = false;
      spawnBtn.classList.remove('cooling');
      updateSpawnButton();
    }, SPAWN_CD);
  }

  function updateSpawnButton() {
    const free = emptyCells().length;
    if (S.cooling) {
      spawnBtn.disabled = true;
      spawnLabel.textContent = 'New Good';
    } else if (free === 0) {
      spawnBtn.disabled = true;
      spawnLabel.textContent = hasLegalMerge()
        ? 'No space — merge to free a cell'
        : 'Board full — merge or clear space';
    } else {
      spawnBtn.disabled = false;
      spawnLabel.textContent = 'New Good';
    }
  }

  /* ---------- merging ---------- */

  /* Single, well-defined hook fired once per combo, after every merge has resolved. */
  function onComboComplete(totalCoins, mergeCount) {
    if (mergeCount >= 2) comboPop(lastMergeIndex, totalCoins, mergeCount);
    if (EGG.on) playEggGif(mergeCount);
  }

  let lastMergeIndex = 0;

  async function doMerge(mover, targetIndex) {
    const keeper = S.cells[targetIndex];
    if (!keeper) return;

    S.busy = true;
    let total = 0;
    let count = 0;

    S.cells[mover.index] = null;
    mover.index = targetIndex;
    mover.el.classList.add('leaving');
    placeItem(mover);
    await wait(MERGE_STEP);
    mover.el.remove();

    total += bumpKeeper(keeper);
    count++;

    let guard = 0;
    while (guard++ < CASCADE_MAX && keeper.tier < MAX_TIER) {
      const match = findMatchingNeighbour(keeper);
      if (!match) break;
      await wait(CASCADE_GAP);
      S.cells[match.index] = null;
      match.index = keeper.index;
      match.el.classList.add('leaving');
      placeItem(match);
      await wait(MERGE_STEP);
      match.el.remove();
      total += bumpKeeper(keeper);
      count++;
    }

    lastMergeIndex = keeper.index;
    S.busy = false;
    afterBoardChange();
    onComboComplete(total, count);
  }

  function bumpKeeper(keeper) {
    keeper.tier++;
    paintItem(keeper);
    popItem(keeper);
    noteTier(keeper.chain, keeper.tier);
    const gain = keeper.tier * 5;
    addCoins(gain);
    coinPop(keeper.index, gain);
    lastMergeIndex = keeper.index;
    return gain;
  }

  function findMatchingNeighbour(keeper) {
    const ns = neighbours(keeper.index);
    for (let k = 0; k < ns.length; k++) {
      const other = S.cells[ns[k]];
      if (other && other !== keeper && other.chain === keeper.chain && other.tier === keeper.tier) return other;
    }
    return null;
  }

  function moveItem(item, index) {
    S.cells[item.index] = null;
    item.index = index;
    S.cells[index] = item;
    placeItem(item);
    afterBoardChange();
  }

  function removeItem(item) {
    if (S.cells[item.index] === item) S.cells[item.index] = null;
    item.el.classList.add('leaving');
    setTimeout(() => item.el.remove(), 160);
  }

  function afterBoardChange() {
    updateSpawnButton();
    updateShop();
    persist();
  }

  /* ---------- drag & drop ---------- */

  let drag = null;

  function innerRect() {
    return itemsEl.getBoundingClientRect();
  }

  function cellFromPoint(x, y) {
    const r = innerRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) return -1;
    const c = Math.min(COLS - 1, Math.floor((x - r.left) / (r.width / COLS)));
    const rw = Math.min(ROWS - 1, Math.floor((y - r.top) / (r.height / ROWS)));
    return rw * COLS + c;
  }

  function orderSlotFromPoint(x, y) {
    const el = document.elementFromPoint(x, y);
    return el ? el.closest('.order-slot') : null;
  }

  itemsEl.addEventListener('pointerdown', (e) => {
    if (S.busy || drag) return;
    const el = e.target.closest ? e.target.closest('.item') : null;
    if (!el || !el.__item) return;
    e.preventDefault();
    drag = { item: el.__item, x0: e.clientX, y0: e.clientY, moved: false, id: e.pointerId };
    window.addEventListener('pointermove', onDragMove);
    window.addEventListener('pointerup', onDragEnd);
    window.addEventListener('pointercancel', onDragEnd);
  });

  function beginDrag(e) {
    const r = innerRect();
    const el = drag.item.el;
    el.style.width = (r.width / COLS) + 'px';
    el.style.height = (r.height / ROWS) + 'px';
    el.classList.add('dragging');
    dragLayer.appendChild(el);
    drag.moved = true;
    moveGhost(e.clientX, e.clientY);
  }

  function moveGhost(x, y) {
    drag.item.el.style.left = x + 'px';
    drag.item.el.style.top = y + 'px';
  }

  function clearHighlights() {
    cellsEl.querySelectorAll('.drop-ok, .drop-merge').forEach((c) => c.classList.remove('drop-ok', 'drop-merge'));
    ordersEl.querySelectorAll('.drop-ok').forEach((c) => c.classList.remove('drop-ok'));
  }

  function onDragMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.moved) {
      if (Math.abs(e.clientX - drag.x0) < 6 && Math.abs(e.clientY - drag.y0) < 6) return;
      beginDrag(e);
    }
    e.preventDefault();
    moveGhost(e.clientX, e.clientY);
    clearHighlights();

    const slot = orderSlotFromPoint(e.clientX, e.clientY);
    if (slot) {
      if (orderMatches(Number(slot.dataset.slot), drag.item)) slot.classList.add('drop-ok');
      return;
    }
    const idx = cellFromPoint(e.clientX, e.clientY);
    const kind = dropKind(drag.item, idx);
    if (kind === 'merge') cellEls[idx].classList.add('drop-merge');
    else if (kind === 'move') cellEls[idx].classList.add('drop-ok');
  }

  function dropKind(item, index) {
    if (index < 0 || index === item.index || !isUnlocked(index)) return null;
    const target = S.cells[index];
    if (!target) return 'move';
    if (target.chain === item.chain && target.tier === item.tier &&
        item.tier < MAX_TIER && areAdjacent(item.index, index)) return 'merge';
    return null;
  }

  function onDragEnd(e) {
    if (!drag || e.pointerId !== drag.id) return;
    window.removeEventListener('pointermove', onDragMove);
    window.removeEventListener('pointerup', onDragEnd);
    window.removeEventListener('pointercancel', onDragEnd);
    clearHighlights();

    const item = drag.item;
    const wasDragging = drag.moved;
    const x = e.clientX, y = e.clientY;
    drag = null;
    if (!wasDragging) return;

    // put the tile back into the board layer at its current cell before animating anything
    const el = item.el;
    el.classList.remove('dragging');
    el.style.width = '';
    el.style.height = '';
    itemsEl.appendChild(el);
    placeItem(item);
    void el.offsetWidth;

    const slot = orderSlotFromPoint(x, y);
    if (slot) {
      const n = Number(slot.dataset.slot);
      if (orderMatches(n, item)) fulfillOrder(n, item);
      return;
    }

    const idx = cellFromPoint(x, y);
    const kind = dropKind(item, idx);
    if (kind === 'merge') doMerge(item, idx);
    else if (kind === 'move') moveItem(item, idx);
  }

  /* ---------- customer orders ---------- */

  function orderMatches(slotIndex, item) {
    const o = S.orders[slotIndex];
    return !!o && o.chain === item.chain && o.tier === item.tier;
  }

  function createOrder(slotIndex) {
    const pool = S.chains.filter((c) => S.maxTier[c] >= 1);
    if (!pool.length) return false;
    const chain = pool[randInt(0, pool.length - 1)];
    const top = S.maxTier[chain];
    const tier = randInt(Math.max(1, top - ORDER_RANGE + 1), top);
    S.orders[slotIndex] = { chain: chain, tier: tier, pay: tier * 20 };
    renderOrders(slotIndex);
    persist();
    return true;
  }

  function fulfillOrder(slotIndex, item) {
    const o = S.orders[slotIndex];
    const pay = o.pay;
    removeItem(item);
    addCoins(pay);
    coinPop(item.index, pay);
    S.orders[slotIndex] = null;
    renderOrders();
    S.nextOrderAt = Math.min(S.nextOrderAt, Date.now() + 6000);
    afterBoardChange();
  }

  function renderOrders(popSlot) {
    for (let i = 0; i < S.orders.length; i++) {
      const el = ordersEl.children[i];
      const o = S.orders[i];
      if (!o) {
        el.className = 'order-slot';
        el.innerHTML = '';
        continue;
      }
      const info = goodInfo(o.chain, o.tier);
      el.className = 'order-slot filled';
      el.innerHTML =
        '<span class="o-tier">' + o.tier + '</span>' +
        '<img src="' + goodSrc(o.chain, o.tier) + '" alt="' + info.name + '">' +
        '<span class="o-pay">+' + o.pay + '</span>';
      el.title = info.name + ' — pays ' + o.pay;
      if (popSlot === i) {
        el.classList.add('pop');
        setTimeout(() => el.classList.remove('pop'), 400);
      }
    }
  }

  function orderTick() {
    const now = Date.now();
    if (now < S.nextOrderAt) return;
    const slot = S.orders.indexOf(null);
    if (slot >= 0 && createOrder(slot)) S.nextOrderAt = now + randInt(ORDER_MIN, ORDER_MAX);
    else S.nextOrderAt = now + 3000;
  }

  /* ---------- shop ---------- */

  const SHOP = [
    {
      id: 'expand',
      icon: 'art/ui/expand.svg',
      name: 'Expand Stall',
      desc: () => (S.expansions < EXPAND_COSTS.length
        ? 'Unlock the next row of ' + COLS + ' cells.'
        : 'The stall is fully expanded.'),
      cost: () => (S.expansions < EXPAND_COSTS.length ? EXPAND_COSTS[S.expansions] : null),
      buy: () => {
        const row = S.unlockedRows;
        S.unlockedRows++;
        S.expansions++;
        paintLocks();
        for (let c = 0; c < COLS; c++) {
          const el = cellEls[row * COLS + c];
          el.classList.remove('unlocking');
          void el.offsetWidth;
          el.classList.add('unlocking');
        }
        showBanner('Stall expanded!', 'art/ui/expand.svg');
      }
    },
    {
      id: 'broom',
      icon: 'art/ui/broom.svg',
      name: 'Broom',
      desc: () => 'Sweep away the ' + BROOM_SWEEP + ' lowest-tier goods on the board.',
      cost: () => BROOM_UNIT * (S.unlockedRows * COLS),
      enabled: () => allItems().length > 0,
      buy: () => {
        const items = allItems().sort((a, b) => a.tier - b.tier).slice(0, BROOM_SWEEP);
        items.forEach(removeItem);
        showBanner('Swept ' + items.length + ' good' + (items.length === 1 ? '' : 's') + '.', 'art/ui/broom.svg');
        afterBoardChange();
      }
    },
    {
      id: 'chain',
      icon: 'art/goods/log.svg',
      name: 'Craft Goods',
      desc: () => 'Unlock a second line of goods (logs → crown) with its own orders.',
      cost: () => (S.chains.indexOf('craft') === -1 ? CHAIN_COST : null),
      buy: () => {
        S.chains.push('craft');
        showBanner('Craft goods unlocked!', 'art/goods/log.svg');
      }
    }
  ];

  function buildShop() {
    SHOP.forEach((entry) => {
      const row = document.createElement('div');
      row.className = 'shop-item';
      row.innerHTML =
        '<img class="s-icon" src="' + entry.icon + '" alt="">' +
        '<span class="s-text"><span class="s-name">' + entry.name + '</span>' +
        '<div class="s-desc"></div></span>' +
        '<button class="buy-btn" type="button"></button>';
      const btn = row.querySelector('.buy-btn');
      btn.addEventListener('click', () => {
        const cost = entry.cost();
        if (cost === null || S.coins < cost) return;
        if (entry.enabled && !entry.enabled()) return;
        addCoins(-cost);
        entry.buy();
        updateShop();
        persist();
      });
      entry.row = row;
      entry.btn = btn;
      shopListEl.appendChild(row);
    });
    updateShop();
  }

  function updateShop() {
    let affordable = false;
    SHOP.forEach((entry) => {
      const cost = entry.cost();
      entry.row.querySelector('.s-desc').textContent = entry.desc();
      if (cost === null) {
        entry.btn.textContent = 'Done';
        entry.btn.className = 'buy-btn done';
        entry.btn.disabled = true;
        return;
      }
      const ok = S.coins >= cost && (!entry.enabled || entry.enabled());
      entry.btn.innerHTML = '<img src="art/ui/coin.svg" alt="">' + cost;
      entry.btn.className = 'buy-btn';
      entry.btn.disabled = !ok;
      if (ok) affordable = true;
    });
    shopBtn.classList.toggle('hint', affordable && shopEl.classList.contains('hidden'));
  }

  function toggleShop(open) {
    shopEl.classList.toggle('hidden', !open);
    updateShop();
  }

  /* ---------- easter egg ---------- */

  const EGG_TAPS = 3;
  const EGG_TAP_WINDOW = 600;
  const EGG_BASE = 4;              // seconds
  const EGG_PER_MERGE = 3;         // seconds per merge in the combo
  const EGG_CAP = 40;              // seconds
  const EGG_LEAD_IN = 600;         // let the combo summary be seen before the gif takes over

  const EGG = { on: false, pool: [], deck: [], playing: false };

  const eggBar = $('#egg-bar');
  const eggStage = $('#egg-stage');
  const eggTime = $('#egg-time');

  let tapCount = 0;
  let tapTimer = null;

  coinsEl.addEventListener('click', () => {
    tapCount++;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => { tapCount = 0; }, EGG_TAP_WINDOW);
    if (tapCount >= EGG_TAPS) {
      tapCount = 0;
      document.body.classList.add('egg');   // palette flips at once, before anything loads
      pickZip();
    }
  });

  function pickZip() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.zip,application/zip';
    input.style.display = 'none';
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      input.remove();
      if (file) loadZip(file);
    });
    document.body.appendChild(input);
    input.click();
  }

  let jszipLoader = null;
  function loadJSZip() {
    if (window.JSZip) return Promise.resolve(window.JSZip);
    if (!jszipLoader) {
      jszipLoader = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'jszip.min.js';
        s.onload = () => resolve(window.JSZip);
        s.onerror = reject;
        document.head.appendChild(s);
      });
    }
    return jszipLoader;
  }

  /* Progressive load: the player keeps playing while the gifs trickle in. */
  async function loadZip(file) {
    EGG.on = true;
    setBar(0.02);
    let JSZipLib;
    try {
      JSZipLib = await loadJSZip();
    } catch (e) {
      hideBar();
      return;
    }
    let zip;
    try {
      zip = await JSZipLib.loadAsync(file);
    } catch (e) {
      hideBar();
      return;
    }

    const entries = [];
    zip.forEach((path, entry) => {
      if (!entry.dir && /\.gif$/i.test(path)) entries.push(entry);
    });
    if (!entries.length) { hideBar(); return; }

    let done = 0;
    for (const entry of entries) {          // zip order, so the first files are ready first
      try {
        const data = await entry.async('blob');
        addGif(URL.createObjectURL(new Blob([data], { type: 'image/gif' })));
      } catch (e) {
        /* skip an unreadable entry and keep going */
      }
      done++;
      setBar(done / entries.length);
    }
    hideBar();
  }

  function setBar(fraction) {
    eggBar.classList.remove('hidden');
    eggBar.style.width = Math.max(2, Math.round(fraction * 100)) + '%';
  }

  function hideBar() {
    eggBar.classList.add('hidden');
    setTimeout(() => { eggBar.style.width = '0'; }, 400);
  }

  function shuffle(list) {
    for (let i = list.length - 1; i > 0; i--) {
      const j = randInt(0, i);
      const tmp = list[i];
      list[i] = list[j];
      list[j] = tmp;
    }
    return list;
  }

  /* Deck: every gif plays once before any repeat. Newcomers slip in among the undrawn
     ones, so the order they finished loading in doesn't decide what is seen first. */
  function addGif(url) {
    EGG.pool.push(url);
    EGG.deck.splice(randInt(0, EGG.deck.length), 0, url);
  }

  function drawGif() {
    if (!EGG.deck.length) {
      if (!EGG.pool.length) return null;
      EGG.deck = shuffle(EGG.pool.slice());
    }
    return EGG.deck.pop();
  }

  function playEggGif(mergeCount) {
    if (EGG.playing) return;
    const url = drawGif();
    if (!url) return;                       // nothing loaded yet: the combo stays as in clean mode
    const seconds = Math.min(EGG_CAP, EGG_BASE + mergeCount * EGG_PER_MERGE);
    EGG.playing = true;

    setTimeout(() => {
      const img = document.createElement('img');
      img.src = url;
      img.alt = '';
      eggStage.insertBefore(img, eggTime);
      eggStage.classList.add('show');
      eggTime.textContent = seconds + 's';

      setTimeout(() => eggTime.classList.add('show'), Math.max(0, seconds * 1000 - 500));
      setTimeout(() => {
        eggStage.classList.remove('show');
        eggTime.classList.remove('show');
        setTimeout(() => { img.remove(); EGG.playing = false; }, 300);
      }, seconds * 1000);
    }, EGG_LEAD_IN);
  }

  /* ---------- wiring ---------- */

  spawnBtn.addEventListener('click', spawn);
  shopBtn.addEventListener('click', () => toggleShop(shopEl.classList.contains('hidden')));
  $('#shop-close').addEventListener('click', () => toggleShop(false));
  shopEl.addEventListener('pointerdown', (e) => { if (e.target === shopEl) toggleShop(false); });
  boardEl.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('resize', () => {
    sizeBoard();
    if (drag && drag.moved) return;
    allItems().forEach(placeItem);
  });

  if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) {
    document.body.classList.add('capacitor');
  }

  window.addEventListener('pagehide', () => persist(true));
  document.addEventListener('visibilitychange', () => { if (document.hidden) persist(true); });

  buildBoard();
  sizeBoard();
  restore();
  buildShop();
  renderOrders();
  updateSpawnButton();
  S.nextOrderAt = Date.now() + FIRST_ORDER;
  setInterval(orderTick, 1000);

  if (location.search.indexOf('debug') !== -1) {
    window.__mm = {
      S: S, spawn: spawn, addCoins: addCoins, makeItem: makeItem, doMerge: doMerge,
      EGG: EGG, loadEggZip: loadZip, playEggGif: playEggGif, drawGif: drawGif
    };
  }
})();
