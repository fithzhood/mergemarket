/* Merge Market — vanilla JS.
   The stall holds goods on a grid. Drag one onto an identical neighbour to merge it into
   the next tier; the merge cascades, and the whole chain from a single move is a "combo".
   Goods come out of the crate at the bottom: drag them where you want them. */

(function () {
  'use strict';

  /* ---------- tuning ---------- */

  const COLS = 5;
  const ROWS = 8;
  const START_ROWS = 4;
  const CELLS = COLS * ROWS;

  const RESTOCK_MS = [1500, 1200, 950, 750];   // crate refill time per Faster Restock level
  const EXPAND_COSTS = [200, 500, 1000, 2000];
  const FINER_COSTS = [800, 1800, 4000, 9000, 20000];
  const FASTER_COSTS = [600, 1500, 3500];
  const BROOM_UNIT = 8;               // broom cost = 8 coins per unlocked cell
  const BROOM_SWEEP = 3;              // goods removed per broom use
  const CHAIN_COST = 1200;

  const COMBO_CAP = 5;                // the combo multiplier stops growing here
  const SEAL_CHANCE = 0.06;           // chance the crate restocks a Merchant's Seal
  const SEAL_FROM_TIER = 3;           // ...but only once the player has reached tier 3
  const SEAL_COLOR = '#b8323f';

  const ORDER_MIN = 20000;
  const ORDER_MAX = 30000;
  const FIRST_ORDER = 8000;
  const ORDER_RANGE = 3;              // orders ask within the top N tiers reached
  const BUNDLE_FROM_TIER = 3;         // bundles (qty > 1) only once tier 3 is reached

  const MERGE_STEP = 150;             // slide animation length
  const CASCADE_GAP = 110;            // pause between cascaded merges
  const CASCADE_MAX = 40;             // safety net, never hit in normal play
  const SAVE_KEY = 'mergemarket-save-v2';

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
    crate: null,                      // { chain, tier } | { seal: true } | null while restocking
    finerLevel: 0,
    fasterLevel: 0,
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
  const crateBtn = $('#crate-btn');
  const crateImg = $('#crate-img');
  const crateLabel = $('#crate-label');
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
  const restockMs = () => RESTOCK_MS[Math.min(S.fasterLevel, RESTOCK_MS.length - 1)];
  const topTier = () => Math.max(S.maxTier.harvest, S.maxTier.craft);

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
    const item = { id: ++uid, chain: chain, tier: tier, index: index, seal: chain === 'seal', el: el };
    el.__item = item;
    S.cells[index] = item;
    paintItem(item);
    placeItem(item);
    itemsEl.appendChild(el);
    return item;
  }

  function paintItem(item) {
    const face = item.el.querySelector('.face');
    const img = item.el.querySelector('img');
    if (item.seal) {
      face.style.backgroundColor = SEAL_COLOR;
      item.el.querySelector('.tier').textContent = '★';
      img.src = 'art/goods/seal.svg';
      img.alt = "Merchant's Seal";
      item.el.classList.remove('light');
      item.el.classList.add('seal');
      item.el.title = "Merchant's Seal — drop it on any good to raise it one tier";
      return;
    }
    const info = goodInfo(item.chain, item.tier);
    face.style.backgroundColor = info.color;
    item.el.querySelector('.tier').textContent = item.tier;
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

  const allItems = () => S.cells.filter(Boolean);
  const goods = () => allItems().filter((it) => !it.seal);
  const upgradable = () => goods().filter((it) => it.tier < MAX_TIER);

  function hasLegalMerge() {
    // a seal anywhere on the board can always be spent on any good below the top tier
    if (allItems().some((it) => it.seal) && upgradable().length) return true;
    for (let i = 0; i < CELLS; i++) {
      const a = S.cells[i];
      if (!a || a.seal || a.tier >= MAX_TIER) continue;
      const ns = neighbours(i);
      for (let k = 0; k < ns.length; k++) {
        const b = S.cells[ns[k]];
        if (b && !b.seal && b.chain === a.chain && b.tier === a.tier) return true;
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
        expansions: S.expansions,
        chains: S.chains,
        maxTier: S.maxTier,
        orders: S.orders,
        crate: S.crate,
        finerLevel: S.finerLevel,
        fasterLevel: S.fasterLevel,
        cells: S.cells.map((c) => (c ? [c.seal ? 'seal' : c.chain, c.tier] : null))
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
    S.finerLevel = Math.min(FINER_COSTS.length, Math.max(0, data.finerLevel | 0));
    S.fasterLevel = Math.min(FASTER_COSTS.length, Math.max(0, data.fasterLevel | 0));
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
        if (!o || !CHAINS[o.chain] || !(o.tier >= 1 && o.tier <= MAX_TIER)) return null;
        const qty = Math.min(3, Math.max(1, o.qty | 0 || 1));
        return { chain: o.chain, tier: o.tier, qty: qty, filled: Math.min(qty - 1, Math.max(0, o.filled | 0)), pay: orderPay(o.tier, qty) };
      });
    }
    if (data.crate && (data.crate.seal || (CHAINS[data.crate.chain] && data.crate.tier >= 1))) {
      S.crate = data.crate.seal ? { seal: true } : { chain: data.crate.chain, tier: Math.min(MAX_TIER, data.crate.tier) };
    }
    data.cells.forEach((c, i) => {
      if (!c || !isUnlocked(i)) return;
      if (c[0] === 'seal') { makeItem('seal', 0, i); return; }
      if (CHAINS[c[0]] && c[1] >= 1 && c[1] <= MAX_TIER) {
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

  function fxAt(index, className, text, life) {
    const el = document.createElement('div');
    el.className = className;
    el.textContent = text;
    el.style.left = ((colOf(index) + 0.5) * 100 / COLS) + '%';
    el.style.top = ((rowOf(index) + 0.5) * 100 / ROWS) + '%';
    fxEl.appendChild(el);
    setTimeout(() => el.remove(), life);
    return el;
  }

  function coinPop(index, amount, multiplier) {
    const el = fxAt(index, 'coin-pop', '+' + amount, 900);
    if (multiplier > 1) {
      const m = document.createElement('span');
      m.className = 'mult';
      m.textContent = '×' + multiplier;
      el.appendChild(m);
    }
  }

  function comboPop(index, total, count) {
    fxAt(index, 'combo-pop', 'Combo ×' + count + '  +' + total, 1150);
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

  /* ---------- the crate ----------
     The crate holds the next good. Drag it out where you want it (or tap to drop it
     anywhere), then it restocks. Placement is the player's main decision. */

  function restockCrate() {
    if (S.crate) return;
    const stuck = !emptyCells().length && !hasLegalMerge();
    if (stuck || (topTier() >= SEAL_FROM_TIER && Math.random() < SEAL_CHANCE)) {
      S.crate = { seal: true };       // guaranteed when the board has nothing left to do
    } else {
      const chain = S.chains[randInt(0, S.chains.length - 1)];
      S.crate = { chain: chain, tier: Math.min(MAX_TIER - 1, 1 + S.finerLevel) };
    }
    renderCrate();
    persist();
  }

  function renderCrate() {
    const ready = !!S.crate && !S.cooling;
    crateBtn.classList.toggle('has-good', !!S.crate);
    crateBtn.classList.toggle('is-seal', !!(S.crate && S.crate.seal));

    if (!S.crate) {
      crateImg.src = 'art/ui/crate.svg';
      crateImg.alt = '';
      crateBtn.style.setProperty('--crate-color', 'transparent');
    } else if (S.crate.seal) {
      crateImg.src = 'art/goods/seal.svg';
      crateImg.alt = "Merchant's Seal";
      crateBtn.style.setProperty('--crate-color', SEAL_COLOR);
    } else {
      crateImg.src = goodSrc(S.crate.chain, S.crate.tier);
      crateImg.alt = goodInfo(S.crate.chain, S.crate.tier).name;
      crateBtn.style.setProperty('--crate-color', goodInfo(S.crate.chain, S.crate.tier).color);
    }

    if (!ready) {
      crateBtn.disabled = true;
      crateLabel.textContent = 'Restocking…';
      return;
    }
    if (S.crate.seal) {
      crateBtn.disabled = !upgradable().length;
      crateLabel.textContent = upgradable().length
        ? "Seal — drop it on any good"
        : 'Nothing to seal yet';
      return;
    }
    if (!emptyCells().length) {
      crateBtn.disabled = true;
      crateLabel.textContent = hasLegalMerge()
        ? 'No space — merge to free a cell'
        : 'Board full — merge or clear space';
      return;
    }
    crateBtn.disabled = false;
    crateLabel.textContent = goodInfo(S.crate.chain, S.crate.tier).name + ' — drag it out';
  }

  /* Consume the crate content and start the restock timer. */
  function useCrate() {
    S.crate = null;
    S.cooling = true;
    const ms = restockMs();
    crateBtn.style.setProperty('--cd', ms + 'ms');
    crateBtn.classList.remove('cooling');
    void crateBtn.offsetWidth;
    crateBtn.classList.add('cooling');
    renderCrate();
    setTimeout(() => {
      S.cooling = false;
      crateBtn.classList.remove('cooling');
      restockCrate();
      renderCrate();
    }, ms);
  }

  function placeFromCrate(index) {
    const c = S.crate;
    if (!c) return;
    const item = c.seal ? makeItem('seal', 0, index) : makeItem(c.chain, c.tier, index);
    item.el.classList.add('spawned');
    if (!c.seal) noteTier(c.chain, c.tier);
    useCrate();
    afterBoardChange();
  }

  /* Dropping the crate straight onto a matching good (or any good, for a seal) merges it. */
  async function mergeFromCrate(targetIndex) {
    const keeper = S.cells[targetIndex];
    if (!keeper) return;
    useCrate();
    S.busy = true;
    popItem(keeper);
    await wait(90);
    await resolveCombo(keeper);
  }

  /* Tap instead of drag: drop it somewhere sensible without thinking about it. */
  function autoPlaceCrate() {
    if (!S.crate || S.cooling || S.busy) return;
    const free = emptyCells();
    if (S.crate.seal && !free.length) {
      const pick = upgradable().sort((a, b) => a.tier - b.tier)[0];
      if (pick) mergeFromCrate(pick.index);
      return;
    }
    if (!free.length) { renderCrate(); return; }
    placeFromCrate(free[randInt(0, free.length - 1)]);
  }

  /* ---------- merging ---------- */

  /* Single, well-defined hook fired once per combo, after every merge has resolved. */
  function onComboComplete(totalCoins, mergeCount) {
    if (mergeCount >= 2) comboPop(lastMergeIndex, totalCoins, mergeCount);
    if (EGG.on) rewardEgg(mergeCount);
  }

  let lastMergeIndex = 0;

  async function doMerge(mover, targetIndex) {
    const keeper = S.cells[targetIndex];
    if (!keeper) return;

    S.busy = true;
    S.cells[mover.index] = null;
    mover.index = targetIndex;
    mover.el.classList.add('leaving');
    placeItem(mover);
    await wait(MERGE_STEP);
    mover.el.remove();
    await resolveCombo(keeper);
  }

  /* The keeper goes up one tier, then keeps eating matching neighbours.
     Each step of the chain pays more than the last — that is what makes a combo a combo. */
  async function resolveCombo(keeper) {
    let total = 0;
    let count = 0;

    total += bumpKeeper(keeper, ++count);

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
      total += bumpKeeper(keeper, ++count);
    }

    lastMergeIndex = keeper.index;
    S.busy = false;
    afterBoardChange();
    onComboComplete(total, count);
  }

  function bumpKeeper(keeper, step) {
    keeper.tier++;
    paintItem(keeper);
    popItem(keeper);
    noteTier(keeper.chain, keeper.tier);
    const multiplier = Math.min(step, COMBO_CAP);
    const gain = keeper.tier * 5 * multiplier;
    addCoins(gain);
    coinPop(keeper.index, gain, multiplier);
    lastMergeIndex = keeper.index;
    return gain;
  }

  function findMatchingNeighbour(keeper) {
    const ns = neighbours(keeper.index);
    for (let k = 0; k < ns.length; k++) {
      const other = S.cells[ns[k]];
      if (other && other !== keeper && !other.seal && other.chain === keeper.chain && other.tier === keeper.tier) return other;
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

  /* A seal is spent on a good anywhere on the board: it ignores adjacency. */
  async function useSeal(seal, targetIndex) {
    const keeper = S.cells[targetIndex];
    if (!keeper || keeper.seal || keeper.tier >= MAX_TIER) return;
    S.busy = true;
    S.cells[seal.index] = null;
    seal.index = targetIndex;
    seal.el.classList.add('leaving');
    placeItem(seal);
    await wait(MERGE_STEP);
    seal.el.remove();
    await resolveCombo(keeper);
  }

  function removeItem(item) {
    if (S.cells[item.index] === item) S.cells[item.index] = null;
    item.el.classList.add('leaving');
    setTimeout(() => item.el.remove(), 160);
  }

  function afterBoardChange() {
    renderCrate();
    updateShop();
    persist();
  }

  /* ---------- drag & drop ---------- */

  let drag = null;

  const innerRect = () => itemsEl.getBoundingClientRect();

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

  /* dragging a good that is already on the board */
  itemsEl.addEventListener('pointerdown', (e) => {
    if (S.busy || drag) return;
    const el = e.target.closest ? e.target.closest('.item') : null;
    if (!el || !el.__item) return;
    e.preventDefault();
    drag = { item: el.__item, x0: e.clientX, y0: e.clientY, moved: false, id: e.pointerId, fromCrate: false };
    listenDrag();
  });

  /* dragging the next good out of the crate */
  crateBtn.addEventListener('pointerdown', (e) => {
    if (S.busy || drag || S.cooling || !S.crate || crateBtn.disabled) return;
    drag = {
      item: null, crate: S.crate, x0: e.clientX, y0: e.clientY,
      moved: false, id: e.pointerId, fromCrate: true
    };
    listenDrag();
  });

  function listenDrag() {
    window.addEventListener('pointermove', onDragMove);
    window.addEventListener('pointerup', onDragEnd);
    window.addEventListener('pointercancel', onDragEnd);
  }

  function ghostFromCrate() {
    const c = drag.crate;
    const el = document.createElement('div');
    el.className = 'item dragging';
    el.innerHTML = '<div class="face"><span class="tier"></span><img alt=""></div>';
    const face = el.querySelector('.face');
    if (c.seal) {
      face.style.backgroundColor = SEAL_COLOR;
      el.querySelector('.tier').textContent = '★';
      el.querySelector('img').src = 'art/goods/seal.svg';
      el.classList.add('seal');
    } else {
      const info = goodInfo(c.chain, c.tier);
      face.style.backgroundColor = info.color;
      el.querySelector('.tier').textContent = c.tier;
      el.querySelector('img').src = goodSrc(c.chain, c.tier);
      el.classList.toggle('light', isLight(info.color));
    }
    return el;
  }

  function beginDrag(e) {
    const r = innerRect();
    const el = drag.fromCrate ? ghostFromCrate() : drag.item.el;
    el.style.width = (r.width / COLS) + 'px';
    el.style.height = (r.height / ROWS) + 'px';
    el.classList.add('dragging');
    dragLayer.appendChild(el);
    drag.el = el;
    drag.moved = true;
    moveGhost(e.clientX, e.clientY);
  }

  function moveGhost(x, y) {
    drag.el.style.left = x + 'px';
    drag.el.style.top = y + 'px';
  }

  function clearHighlights() {
    cellsEl.querySelectorAll('.drop-ok, .drop-merge, .drop-seal').forEach((c) => c.classList.remove('drop-ok', 'drop-merge', 'drop-seal'));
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

    if (!drag.fromCrate) {
      const slot = orderSlotFromPoint(e.clientX, e.clientY);
      if (slot) {
        if (orderMatches(Number(slot.dataset.slot), drag.item)) slot.classList.add('drop-ok');
        return;
      }
    }
    const idx = cellFromPoint(e.clientX, e.clientY);
    const kind = dropKind(idx);
    if (kind === 'merge') cellEls[idx].classList.add('drop-merge');
    else if (kind === 'seal') cellEls[idx].classList.add('drop-seal');
    else if (kind === 'move') cellEls[idx].classList.add('drop-ok');
  }

  /* What would happen if the thing being dragged were dropped on this cell? */
  function dropKind(index) {
    if (index < 0 || !isUnlocked(index)) return null;
    const target = S.cells[index];
    const carried = drag.fromCrate ? drag.crate : drag.item;
    const isSeal = drag.fromCrate ? !!drag.crate.seal : !!drag.item.seal;

    if (!drag.fromCrate && index === drag.item.index) return null;

    if (!target) return 'move';
    if (target.seal) return null;                       // nothing merges into a seal
    if (isSeal) return target.tier < MAX_TIER ? 'seal' : null;
    if (target.chain !== carried.chain || target.tier !== carried.tier || target.tier >= MAX_TIER) return null;
    // goods already on the board still need to be neighbours; the crate drops straight in
    return drag.fromCrate || areAdjacent(drag.item.index, index) ? 'merge' : null;
  }

  function onDragEnd(e) {
    if (!drag || e.pointerId !== drag.id) return;
    window.removeEventListener('pointermove', onDragMove);
    window.removeEventListener('pointerup', onDragEnd);
    window.removeEventListener('pointercancel', onDragEnd);
    clearHighlights();

    const d = drag;
    const x = e.clientX, y = e.clientY;

    if (!d.moved) {
      drag = null;
      if (d.fromCrate) autoPlaceCrate();
      return;
    }

    if (d.fromCrate) {
      d.el.remove();
      const idx = cellFromPoint(x, y);
      const kind = dropKind(idx);
      drag = null;
      if (kind === 'move') placeFromCrate(idx);
      else if (kind === 'merge' || kind === 'seal') mergeFromCrate(idx);
      return;
    }

    // put the tile back into the board layer at its current cell before animating anything
    const item = d.item;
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
      drag = null;
      if (orderMatches(n, item)) fulfillOrder(n, item);
      return;
    }

    const idx = cellFromPoint(x, y);
    const kind = dropKind(idx);
    drag = null;
    if (kind === 'merge') doMerge(item, idx);
    else if (kind === 'seal') useSeal(item, idx);
    else if (kind === 'move') moveItem(item, idx);
  }

  /* ---------- customer orders ----------
     Some customers want more than one of the same good. A bundle pays a premium, which
     is the only reason to ever hold goods back instead of merging everything upwards. */

  function orderPay(tier, qty) {
    return Math.round(tier * 20 * qty * (1 + 0.25 * (qty - 1)));
  }

  function orderMatches(slotIndex, item) {
    const o = S.orders[slotIndex];
    return !!o && !item.seal && o.chain === item.chain && o.tier === item.tier;
  }

  function createOrder(slotIndex) {
    const pool = S.chains.filter((c) => S.maxTier[c] >= 1);
    if (!pool.length) return false;
    const chain = pool[randInt(0, pool.length - 1)];
    const top = S.maxTier[chain];
    const tier = randInt(Math.max(1, top - ORDER_RANGE + 1), top);
    let qty = 1;
    if (top >= BUNDLE_FROM_TIER) {
      const roll = Math.random();
      qty = roll < 0.08 ? 3 : roll < 0.30 ? 2 : 1;
    }
    S.orders[slotIndex] = { chain: chain, tier: tier, qty: qty, filled: 0, pay: orderPay(tier, qty) };
    renderOrders(slotIndex);
    persist();
    return true;
  }

  function fulfillOrder(slotIndex, item) {
    const o = S.orders[slotIndex];
    removeItem(item);
    o.filled++;
    if (o.filled < o.qty) {
      renderOrders(slotIndex);
      afterBoardChange();
      return;
    }
    addCoins(o.pay);
    coinPop(item.index, o.pay, 0);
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
        el.title = '';
        continue;
      }
      const info = goodInfo(o.chain, o.tier);
      el.className = 'order-slot filled' + (o.qty > 1 ? ' bundle' : '');
      el.innerHTML =
        '<span class="o-tier">' + o.tier + '</span>' +
        (o.qty > 1 ? '<span class="o-qty">' + o.filled + '/' + o.qty + '</span>' : '') +
        '<img src="' + goodSrc(o.chain, o.tier) + '" alt="' + info.name + '">' +
        '<span class="o-pay">+' + o.pay + '</span>';
      el.title = o.qty > 1
        ? o.qty + '× ' + info.name + ' — pays ' + o.pay + ' on delivery'
        : info.name + ' — pays ' + o.pay;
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
      id: 'finer',
      icon: 'art/ui/crate.svg',
      name: 'Finer Goods',
      desc: () => (S.finerLevel < FINER_COSTS.length
        ? 'The crate starts stocking tier ' + (2 + S.finerLevel) + ' goods.'
        : 'The crate stocks the finest goods it can.'),
      cost: () => (S.finerLevel < FINER_COSTS.length ? FINER_COSTS[S.finerLevel] : null),
      buy: () => {
        S.finerLevel++;
        showBanner('The crate now stocks tier ' + (1 + S.finerLevel) + '!', 'art/ui/crate.svg');
        renderCrate();
      }
    },
    {
      id: 'faster',
      icon: 'art/ui/faster.svg',
      name: 'Faster Restock',
      desc: () => (S.fasterLevel < FASTER_COSTS.length
        ? 'Restock the crate in ' + (RESTOCK_MS[S.fasterLevel + 1] / 1000).toFixed(2) + 's instead of ' + (restockMs() / 1000).toFixed(2) + 's.'
        : 'The crate restocks as fast as it can.'),
      cost: () => (S.fasterLevel < FASTER_COSTS.length ? FASTER_COSTS[S.fasterLevel] : null),
      buy: () => {
        S.fasterLevel++;
        showBanner('Restock is faster now!', 'art/ui/faster.svg');
      }
    },
    {
      id: 'broom',
      icon: 'art/ui/broom.svg',
      name: 'Broom',
      desc: () => 'Sweep away the ' + BROOM_SWEEP + ' lowest-tier goods on the board.',
      cost: () => BROOM_UNIT * (S.unlockedRows * COLS),
      enabled: () => goods().length > 0,
      buy: () => {
        const swept = goods().sort((a, b) => a.tier - b.tier).slice(0, BROOM_SWEEP);
        swept.forEach(removeItem);
        showBanner('Swept ' + swept.length + ' good' + (swept.length === 1 ? '' : 's') + '.', 'art/ui/broom.svg');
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
  const EGG_BASE = 4;              // seconds earned by any combo
  const EGG_PER_MERGE = 3;         // ...plus this much per merge in the chain
  const EGG_CAP = 40;              // per combo
  const REEL_CAP = 180;            // the bank stops filling here
  const REEL_SLICE = 8;            // seconds each gif gets inside a reel
  const EGG_AUTOPLAY = false;      // true = the spec's original "one gif right after every combo"
  const EGG_LEAD_IN = 600;         // ...in that mode, let the coin summary be seen first

  const EGG = { on: false, pool: [], deck: [], playing: false, bank: 0 };

  const eggBar = $('#egg-bar');
  const eggStage = $('#egg-stage');
  const eggTime = $('#egg-time');
  const reelBtn = $('#reel-btn');
  const reelLabel = $('#reel-label');

  let tapCount = 0;
  let tapTimer = null;

  coinsEl.addEventListener('click', () => {
    tapCount++;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => { tapCount = 0; }, EGG_TAP_WINDOW);
    if (tapCount >= EGG_TAPS) {
      tapCount = 0;
      document.body.classList.add('egg');   // palette flips at once, before anything loads
      reelBtn.hidden = EGG_AUTOPLAY;
      renderReel();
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
    reelBtn.hidden = EGG_AUTOPLAY;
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
      renderReel();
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

  /* A combo earns screen time instead of spending it immediately: the seconds go into
     the reel, and the player decides when to sit back and watch. */
  function rewardEgg(mergeCount) {
    const seconds = Math.min(EGG_CAP, EGG_BASE + mergeCount * EGG_PER_MERGE);
    if (EGG_AUTOPLAY) { autoPlayGif(seconds); return; }
    EGG.bank = Math.min(REEL_CAP, EGG.bank + seconds);
    renderReel();
    reelBtn.classList.remove('earned');
    void reelBtn.offsetWidth;
    reelBtn.classList.add('earned');
  }

  function renderReel() {
    if (reelBtn.hidden) return;
    reelLabel.textContent = Math.round(EGG.bank) + 's';
    reelBtn.disabled = EGG.bank < 1 || !EGG.pool.length || EGG.playing;
    reelBtn.classList.toggle('full', EGG.bank >= REEL_CAP);
  }

  async function playReel() {
    if (EGG.playing || EGG.bank < 1 || !EGG.pool.length) return;
    EGG.playing = true;
    renderReel();
    const watched = Math.round(EGG.bank);
    eggStage.classList.add('show');

    while (EGG.bank >= 1 && EGG.pool.length) {
      const slice = Math.min(EGG.bank, REEL_SLICE);
      const url = drawGif();
      if (!url) break;
      const img = document.createElement('img');
      img.src = url;
      img.alt = '';
      eggStage.insertBefore(img, eggTime);
      const last = EGG.bank - slice < 1;
      if (last) {
        eggTime.textContent = watched + 's';
        setTimeout(() => eggTime.classList.add('show'), Math.max(0, slice * 1000 - 500));
      }
      await wait(slice * 1000);
      img.remove();
      EGG.bank -= slice;
    }

    EGG.bank = 0;
    eggStage.classList.remove('show');
    eggTime.classList.remove('show');
    EGG.playing = false;
    renderReel();
  }

  /* Kept for EGG_AUTOPLAY: one gif right after the combo, as in the original spec. */
  function autoPlayGif(seconds) {
    if (EGG.playing) return;
    const url = drawGif();
    if (!url) return;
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

  crateBtn.addEventListener('click', (e) => { e.preventDefault(); });
  reelBtn.addEventListener('click', playReel);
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
  restockCrate();
  renderCrate();
  S.nextOrderAt = Date.now() + FIRST_ORDER;
  setInterval(orderTick, 1000);

  if (location.search.indexOf('debug') !== -1) {
    window.__mm = {
      S: S, makeItem: makeItem, addCoins: addCoins, doMerge: doMerge, useSeal: useSeal,
      restockCrate: restockCrate, placeFromCrate: placeFromCrate, autoPlaceCrate: autoPlaceCrate,
      renderOrders: renderOrders, createOrder: createOrder,
      EGG: EGG, loadEggZip: loadZip, drawGif: drawGif, playReel: playReel, rewardEgg: rewardEgg
    };
  }
})();
