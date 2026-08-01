/* Merge Market — vanilla JS.
   Goods sit on a grid and move like chess pieces: tap one, the cells it can reach light up,
   tap a cell to move there. Landing on an identical good merges it into the next tier, and
   the new good keeps travelling to whatever it can reach — that chain is the combo.
   What the market pays for is the demand queue at the top, which shifts on every move. */

(function () {
  'use strict';

  /* ---------- tuning ---------- */

  const COLS = 5;
  const ROWS = 8;
  const START_ROWS = 4;
  const CELLS = COLS * ROWS;

  /* the crate gets slower the fuller the stall is — merging is what keeps supply flowing,
     and the wait is long enough that hoarding goods is genuinely expensive */
  const RESTOCK_MIN = 1800;           // ms on an empty stall
  const RESTOCK_MAX = 12000;          // ms when every unlocked cell is taken
  const FASTER_FACTOR = [1, 0.8, 0.65, 0.5];

  const EXPAND_COSTS = [200, 500, 1000, 2000];
  const FINER_COSTS = [800, 1800, 4000, 9000, 20000];
  const FASTER_COSTS = [600, 1500, 3500];
  const BROOM_UNIT = 8;
  const BROOM_SWEEP = 3;
  const CHAIN_COST = 1200;

  const COMBO_CAP = 5;                // the combo multiplier stops growing here
  const BASE_MULTS = [3, 2, 0];       // demand seats, left to right, before any upgrade
  const EXTRA_START = 4;              // first seat bought with coins pays ×4, then ×5…
  const MAX_SEATS = 7;
  const SPEND_PER_SEAT = 1000;        // coins spent in the shop per extra seat

  /* what comes out of the crate: the humblest good it stocks turns up 80% of the time, and
     the other 20% is split among everything else the player has unlocked, halving with every
     rank — so a high good is a small windfall and the seal is always the rarest thing of all */
  const CRATE_BASE_SHARE = 80;
  const CRATE_REST_SHARE = 20;
  const SEAL_MAX_WEIGHT = 2;          // keeps the seal rare even when nothing else competes
  const SEAL_FROM_TIER = 3;           // ...and it stays out of the game until tier 3 is reached
  const SEAL_COLOR = '#b8323f';

  const MOVE_STEP = 170;
  const CASCADE_GAP = 130;
  const CASCADE_MAX = 40;
  const SAVE_KEY = 'mergemarket-save-v4';

  /* ---------- state ---------- */

  const S = {
    cells: new Array(CELLS).fill(null),
    unlockedRows: START_ROWS,
    coins: 0,
    spent: 0,                         // everything ever paid to the shop — buys demand seats
    expansions: 0,
    chains: ['harvest'],
    maxTier: { harvest: 0, craft: 0 },
    slots: [],                        // demand queue: index 0 is the leftmost seat
    crate: null,
    finerLevel: 0,
    fasterLevel: 0,
    selected: null,
    reach: { moves: [], merges: [] },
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
  const hintEl = $('#hint');
  const coinsEl = $('#coins');
  const coinValueEl = $('#coin-value');
  const slotsEl = $('#slots');
  const crateBtn = $('#crate-btn');
  const crateImg = $('#crate-img');
  const crateLabel = $('#crate-label');
  const shopBtn = $('#shop-btn');
  const shopEl = $('#shop');
  const shopListEl = $('#shop-list');
  const stageEl = $('#stage');
  const cellEls = [];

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
  const crateTier = () => Math.min(MAX_TIER - 1, 1 + S.finerLevel);

  function offset(index, dr, dc) {
    const r = rowOf(index) + dr;
    const c = colOf(index) + dc;
    if (r < 0 || r >= ROWS || c < 0 || c >= COLS) return -1;
    return r * COLS + c;
  }

  function isLight(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) > 165;
  }

  const occupancy = () => Math.min(1, allItems().length / (S.unlockedRows * COLS));

  function restockMs() {
    const ms = RESTOCK_MIN + (RESTOCK_MAX - RESTOCK_MIN) * occupancy();
    return Math.round(ms * FASTER_FACTOR[Math.min(S.fasterLevel, FASTER_FACTOR.length - 1)]);
  }

  /* ---------- movement ---------- */

  const boardCell = (i) => S.cells[i];

  function reachable(item, cellAt) {
    cellAt = cellAt || boardCell;
    const moves = [];
    const merges = [];

    if (item.seal) {                              // a seal steps one cell, but reaches any good
      for (let k = 0; k < ALL8.length; k++) {
        const t = offset(item.index, ALL8[k][0], ALL8[k][1]);
        if (t >= 0 && isUnlocked(t) && !cellAt(t)) moves.push(t);
      }
      for (let i = 0; i < CELLS; i++) {
        const o = cellAt(i);
        if (o && !o.seal && o.tier < MAX_TIER) merges.push(i);
      }
      return { moves: moves, merges: merges };
    }

    const rule = moveOf(item.tier);
    const canMerge = item.tier < MAX_TIER;

    if (rule.slides) {
      for (let d = 0; d < rule.slides.length; d++) {
        const dr = rule.slides[d][0], dc = rule.slides[d][1];
        for (let step = 1; step <= rule.range; step++) {
          const t = offset(item.index, dr * step, dc * step);
          if (t < 0 || !isUnlocked(t)) break;
          const o = cellAt(t);
          if (!o) { moves.push(t); continue; }
          if (canMerge && !o.seal && o.chain === item.chain && o.tier === item.tier) merges.push(t);
          break;                                   // anything in the way stops the slide
        }
      }
    }
    if (rule.jumps) {
      for (let d = 0; d < rule.jumps.length; d++) {
        const t = offset(item.index, rule.jumps[d][0], rule.jumps[d][1]);
        if (t < 0 || !isUnlocked(t)) continue;
        const o = cellAt(t);
        if (!o) { moves.push(t); continue; }
        if (canMerge && !o.seal && o.chain === item.chain && o.tier === item.tier) merges.push(t);
      }
    }
    return { moves: moves, merges: merges };
  }

  /* Which reachable twin should the new good travel to? The one that leaves it able to
     keep going, so a well-built board pays a long chain instead of a single hop. */
  function pickCascadeTarget(mover) {
    const targets = reachable(mover).merges;
    if (!targets.length) return -1;
    if (targets.length === 1) return targets[0];
    let best = targets[0];
    let bestScore = -1;
    for (let k = 0; k < targets.length; k++) {
      const t = targets[k];
      const ghost = { chain: mover.chain, tier: mover.tier + 1, index: t, seal: false };
      const cellAt = (i) => (i === mover.index ? null : i === t ? ghost : S.cells[i]);
      const score = reachable(ghost, cellAt).merges.length;
      if (score > bestScore) { bestScore = score; best = t; }
    }
    return best;
  }

  function hasLegalMerge() {
    for (let i = 0; i < CELLS; i++) {
      const it = S.cells[i];
      if (it && reachable(it).merges.length) return true;
    }
    return false;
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
    for (let i = 0; i < CELLS; i++) cellEls[i].classList.toggle('locked', !isUnlocked(i));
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
      item.el.title = "Merchant's Seal — spend it on any good to raise it one tier";
      return;
    }
    const info = goodInfo(item.chain, item.tier);
    face.style.backgroundColor = info.color;
    item.el.querySelector('.tier').textContent = item.tier;
    img.src = goodSrc(item.chain, item.tier);
    img.alt = info.name;
    item.el.classList.toggle('light', isLight(info.color));
    item.el.title = info.name + ' — ' + moveOf(item.tier).label;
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

  function topBoardTier() {
    let top = 0;
    goods().forEach((it) => { if (it.tier > top) top = it.tier; });
    return top;
  }

  /* ---------- saving ---------- */

  let saveTimer = null;

  function persist(now) {
    clearTimeout(saveTimer);
    if (!now) { saveTimer = setTimeout(() => persist(true), 400); return; }
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({
        coins: S.coins,
        spent: S.spent,
        expansions: S.expansions,
        chains: S.chains,
        maxTier: S.maxTier,
        slots: S.slots,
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
    S.spent = Math.max(0, data.spent | 0);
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
    if (Array.isArray(data.slots)) {
      S.slots = data.slots.map((s) => {
        if (!s || s.empty) return { empty: true };
        return (CHAINS[s.chain] && s.tier >= 1 && s.tier <= MAX_TIER) ? { chain: s.chain, tier: s.tier } : { empty: true };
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

  function fxAt(index, className, life) {
    const el = document.createElement('div');
    el.className = className;
    el.style.left = ((colOf(index) + 0.5) * 100 / COLS) + '%';
    el.style.top = ((rowOf(index) + 0.5) * 100 / ROWS) + '%';
    fxEl.appendChild(el);
    setTimeout(() => el.remove(), life);
    return el;
  }

  function coinPop(index, amount, comboMult, demandMult) {
    const el = fxAt(index, 'coin-pop', 950);
    el.textContent = '+' + amount;
    if (comboMult > 1) {
      const m = document.createElement('span');
      m.className = 'mult';
      m.textContent = '×' + comboMult;
      el.appendChild(m);
    }
    if (demandMult !== 1) {
      const m = document.createElement('span');
      m.className = 'slot-mult';
      m.textContent = '×' + demandMult;
      el.appendChild(m);
    }
  }

  function comboPop(index, total, count) {
    fxAt(index, 'combo-pop', 1150).textContent = 'Combo ×' + count + '  +' + total;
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

  /* returns true when this tier had never been reached before */
  function noteTier(chain, tier) {
    if (tier <= S.maxTier[chain]) return false;
    S.maxTier[chain] = tier;
    if (tier >= 2) showBanner('New good discovered: ' + goodInfo(chain, tier).name + '!', goodSrc(chain, tier));
    return tier >= 2;
  }

  /* ---------- the demand queue ----------
     Seats pay ×3, ×2 and ×0 from left to right, and every seat the same good sits in
     multiplies together: bread on ×3 and ×2 is worth six times, but if it is also on the
     ×0 seat the whole thing is worth nothing. Coins spent in the shop buy more seats on
     the left (×4, ×5 …), which both pay more and give the queue more room to ripen. */

  function seatCount() {
    return Math.min(MAX_SEATS, BASE_MULTS.length + Math.floor(S.spent / SPEND_PER_SEAT));
  }

  function seatMults() {
    const extra = seatCount() - BASE_MULTS.length;
    const out = [];
    for (let k = extra; k >= 1; k--) out.push(EXTRA_START + k - 1);
    return out.concat(BASE_MULTS);
  }

  /* Everything the market could ask for right now, with "nothing" as one more entry in the
     pool rather than a fixed chance: with only bread around it is bread or nothing, half and
     half, and the wider the range of goods gets the rarer an empty seat becomes. */
  function demandPool() {
    const min = Math.min(MAX_TIER, crateTier() + 1);
    const max = Math.min(MAX_TIER, Math.max(min, topBoardTier() + 1));
    const pool = [];
    for (let c = 0; c < S.chains.length; c++) {
      for (let t = min; t <= max; t++) pool.push({ chain: S.chains[c], tier: t });
    }
    pool.push({ empty: true });
    return pool;
  }

  function newSlotEntry() {
    const pool = demandPool();
    const pick = pool[randInt(0, pool.length - 1)];
    return pick.empty ? { empty: true } : { chain: pick.chain, tier: pick.tier };
  }

  /* keeps the queue as long as the seats the player has paid for */
  function syncSeats() {
    const want = seatCount();
    let grew = false;
    while (S.slots.length < want) { S.slots.push(newSlotEntry()); grew = true; }
    while (S.slots.length > want) S.slots.pop();
    renderSlots();
    return grew;
  }

  function cycleSlots() {
    S.slots.shift();
    S.slots.push(newSlotEntry());
    renderSlots(S.slots.length - 1);
    persist();
  }

  function renderSlots(enterIndex) {
    const mults = seatMults();
    while (slotsEl.children.length < S.slots.length) {
      const el = document.createElement('div');
      el.className = 'mult-slot';
      slotsEl.appendChild(el);
    }
    while (slotsEl.children.length > S.slots.length) slotsEl.lastChild.remove();

    for (let i = 0; i < S.slots.length; i++) {
      const el = slotsEl.children[i];
      const s = S.slots[i];
      const mult = mults[i];
      el.className = 'mult-slot' + (mult === 0 ? ' zero' : '') + (s && s.empty ? ' empty' : '');
      if (!s || s.empty) {
        el.innerHTML = '<span class="m-none">—</span><span class="m-mult">×' + mult + '</span>';
        el.title = 'Nobody is asking for anything on this seat';
      } else {
        const info = goodInfo(s.chain, s.tier);
        el.innerHTML =
          '<span class="m-tier">' + s.tier + '</span>' +
          '<img src="' + goodSrc(s.chain, s.tier) + '" alt="' + info.name + '">' +
          '<span class="m-mult">×' + mult + '</span>';
        el.title = mult === 0
          ? 'Making a ' + info.name + ' while it sits here pays nothing'
          : 'Making a ' + info.name + ' now multiplies the coins by ' + mult;
      }
      if (enterIndex === i) {
        el.classList.remove('enter');
        void el.offsetWidth;
        el.classList.add('enter');
      }
    }
  }

  /* every seat holding this good multiplies in — including the ×0 one */
  function demandMultiplier(chain, tier) {
    const mults = seatMults();
    let product = 1;
    let matched = false;
    for (let i = 0; i < S.slots.length; i++) {
      const s = S.slots[i];
      if (s && !s.empty && s.chain === chain && s.tier === tier) {
        product *= mults[i];
        matched = true;
      }
    }
    return matched ? product : 1;
  }

  function flashSlots(chain, tier) {
    for (let i = 0; i < S.slots.length; i++) {
      const s = S.slots[i];
      if (s && !s.empty && s.chain === chain && s.tier === tier) {
        const el = slotsEl.children[i];
        el.classList.remove('hit');
        void el.offsetWidth;
        el.classList.add('hit');
      }
    }
  }

  /* ---------- the crate ---------- */

  /* Everything the crate could hold, with the weight of each. The lowest good it stocks keeps
     80% of the mass; every rank above it halves the share of what is left; the seal continues
     that decay one step further, so it is always the rarest entry in the list. */
  function cratePool() {
    const minTier = crateTier();
    const entries = [];
    let deepest = 0;
    S.chains.forEach((chain) => {
      const top = Math.max(minTier, Math.min(MAX_TIER, S.maxTier[chain]));
      for (let t = minTier; t <= top; t++) {
        const k = t - minTier;
        if (k > deepest) deepest = k;
        const share = k === 0 ? CRATE_BASE_SHARE : CRATE_REST_SHARE / Math.pow(2, k);
        entries.push({ chain: chain, tier: t, weight: share / S.chains.length });
      }
    });
    if (Math.max(S.maxTier.harvest, S.maxTier.craft) >= SEAL_FROM_TIER) {
      entries.push({
        seal: true,                             // one step past the rarest good of any chain
        weight: Math.min(CRATE_REST_SHARE / Math.pow(2, deepest + 1) / S.chains.length, SEAL_MAX_WEIGHT)
      });
    }
    return entries;
  }

  function drawFromCratePool() {
    const pool = cratePool();
    let total = 0;
    for (let i = 0; i < pool.length; i++) total += pool[i].weight;
    let roll = Math.random() * total;
    for (let i = 0; i < pool.length; i++) {
      roll -= pool[i].weight;
      if (roll <= 0) return pool[i];
    }
    return pool[0];
  }

  function restockCrate() {
    if (S.crate) return;
    if (!emptyCells().length && !hasLegalMerge()) {
      S.crate = { seal: true };                 // the stall is stuck: the seal is the way out
    } else {
      const pick = drawFromCratePool();
      S.crate = pick.seal ? { seal: true } : { chain: pick.chain, tier: pick.tier };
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
      crateLabel.textContent = 'Restocking… stall ' + Math.round(occupancy() * 100) + '% full';
      return;
    }
    if (S.crate.seal) {
      crateBtn.disabled = !(emptyCells().length || upgradable().length);
      crateLabel.textContent = emptyCells().length ? 'Seal — tap to unload' : 'Seal — tap to spend it';
      return;
    }
    if (!emptyCells().length) {
      crateBtn.disabled = true;
      crateLabel.textContent = hasLegalMerge() ? 'No space — merge to free a cell' : 'Board full — clear some space';
      return;
    }
    crateBtn.disabled = false;
    crateLabel.textContent = goodInfo(S.crate.chain, S.crate.tier).name + ' — tap to unload';
  }

  function useCrate() {
    S.crate = null;
    S.cooling = true;
    const ms = restockMs();                     // read after the board changed: fuller = slower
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

  function unloadCrate() {
    if (!S.crate || S.cooling || S.busy) return;
    clearSelection();
    const free = emptyCells();
    if (!free.length) {
      if (S.crate.seal) {                       // no room: spend it on the humblest good instead
        const pick = upgradable().sort((a, b) => a.tier - b.tier)[0];
        if (!pick) return;
        const seal = { seal: true, chain: 'seal', tier: 0, index: pick.index, el: null };
        useCrate();
        runCombo(pick, pick.index, seal);
      }
      return;
    }
    const index = free[randInt(0, free.length - 1)];
    const c = S.crate;
    const item = c.seal ? makeItem('seal', 0, index) : makeItem(c.chain, c.tier, index);
    item.el.classList.add('spawned');
    if (!c.seal) noteTier(c.chain, c.tier);
    useCrate();
    afterBoardChange();
  }

  /* ---------- selection ---------- */

  function clearSelection() {
    if (S.selected) S.selected.el.classList.remove('selected');
    S.selected = null;
    S.reach = { moves: [], merges: [] };
    for (let i = 0; i < CELLS; i++) cellEls[i].classList.remove('can-move', 'can-merge', 'can-seal');
    itemsEl.querySelectorAll('.target, .target-seal').forEach((el) => el.classList.remove('target', 'target-seal'));
    hintEl.classList.remove('show');
  }

  function selectItem(item) {
    clearSelection();
    S.selected = item;
    item.el.classList.add('selected');
    S.reach = reachable(item);

    S.reach.moves.forEach((i) => cellEls[i].classList.add('can-move'));
    S.reach.merges.forEach((i) => {
      cellEls[i].classList.add(item.seal ? 'can-seal' : 'can-merge');
      const other = S.cells[i];
      if (other) other.el.classList.add(item.seal ? 'target-seal' : 'target');
    });

    hintEl.innerHTML = '';
    const img = document.createElement('img');
    img.src = item.seal ? 'art/goods/seal.svg' : goodSrc(item.chain, item.tier);
    img.alt = '';
    hintEl.appendChild(img);
    hintEl.appendChild(document.createTextNode(
      item.seal ? 'Seal — spend it on any good' : goodInfo(item.chain, item.tier).name + ' · ' + moveOf(item.tier).label
    ));
    hintEl.classList.add('show');
  }

  function cellFromPoint(x, y) {
    const r = itemsEl.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) return -1;
    const c = Math.min(COLS - 1, Math.floor((x - r.left) / (r.width / COLS)));
    const rw = Math.min(ROWS - 1, Math.floor((y - r.top) / (r.height / ROWS)));
    return rw * COLS + c;
  }

  function tapCell(index) {
    if (S.busy || index < 0 || !isUnlocked(index)) return;
    const here = S.cells[index];
    const sel = S.selected;

    if (sel) {
      if (S.reach.merges.indexOf(index) !== -1) {
        clearSelection();
        if (sel.seal) runCombo(S.cells[index], index, sel);
        else runCombo(sel, index, null);
        return;
      }
      if (S.reach.moves.indexOf(index) !== -1) {
        clearSelection();
        moveItem(sel, index);
        return;
      }
      if (here && here !== sel) { selectItem(here); return; }
      clearSelection();
      return;
    }
    if (here) selectItem(here);
  }

  /* ---------- moving and merging ---------- */

  function moveItem(item, index) {
    S.cells[item.index] = null;
    item.index = index;
    S.cells[index] = item;
    placeItem(item);
    eggOnQuietMove();
    endPlayerTurn();
  }

  async function travelAndAbsorb(mover, targetIndex, step) {
    const target = S.cells[targetIndex];
    const gone = target.el;
    gone.classList.add('leaving');
    setTimeout(() => gone.remove(), 260);
    S.cells[mover.index] = null;
    S.cells[targetIndex] = mover;
    mover.index = targetIndex;
    placeItem(mover);
    await wait(MOVE_STEP);
    return levelUp(mover, step);
  }

  function levelUp(item, step) {
    item.tier++;
    paintItem(item);
    popItem(item);
    const isNew = noteTier(item.chain, item.tier);
    const demand = demandMultiplier(item.chain, item.tier);
    if (demand !== 1) flashSlots(item.chain, item.tier);
    const comboMult = Math.min(step, COMBO_CAP);
    const gain = item.tier * 5 * comboMult * demand;
    addCoins(gain);
    coinPop(item.index, gain, comboMult, demand);
    eggOnMerge(item.tier, demand, isNew);
    return gain;
  }

  async function runCombo(mover, firstTarget, sealUsed) {
    S.busy = true;
    let step = 0;
    let total = 0;

    if (sealUsed) {
      if (sealUsed.el) {
        S.cells[sealUsed.index] = null;
        sealUsed.index = firstTarget;
        sealUsed.el.classList.add('leaving');
        placeItem(sealUsed);
        await wait(MOVE_STEP);
        sealUsed.el.remove();
      }
      total += levelUp(mover, ++step);
    } else {
      total += await travelAndAbsorb(mover, firstTarget, ++step);
    }

    while (step < CASCADE_MAX && mover.tier < MAX_TIER) {
      const next = pickCascadeTarget(mover);
      if (next < 0) break;
      await wait(CASCADE_GAP);
      total += await travelAndAbsorb(mover, next, ++step);
    }

    S.busy = false;
    if (step >= 2) comboPop(mover.index, total, step);
    endPlayerTurn();
    playEggQueue();
  }

  /* Every move of the player's own hand shifts the demand queue. */
  function endPlayerTurn() {
    cycleSlots();
    afterBoardChange();
  }

  function removeItem(item) {
    if (S.cells[item.index] === item) S.cells[item.index] = null;
    if (S.selected === item) clearSelection();
    item.el.classList.add('leaving');
    setTimeout(() => item.el.remove(), 200);
  }

  function afterBoardChange() {
    renderCrate();
    updateShop();
    persist();
  }

  /* ---------- shop ---------- */

  const SHOP = [
    {
      id: 'expand',
      icon: 'art/ui/expand.svg',
      name: 'Expand Stall',
      desc: () => (S.expansions < EXPAND_COSTS.length
        ? 'Unlock the next row of ' + COLS + ' cells — more room also means faster restocking.'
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
        showBanner('The crate now stocks tier ' + crateTier() + '!', 'art/ui/crate.svg');
        renderCrate();
      }
    },
    {
      id: 'faster',
      icon: 'art/ui/faster.svg',
      name: 'Faster Restock',
      desc: () => (S.fasterLevel < FASTER_COSTS.length
        ? 'Cut the restock wait to ' + Math.round(FASTER_FACTOR[S.fasterLevel + 1] * 100) + '% (now ' + (restockMs() / 1000).toFixed(2) + 's).'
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
      desc: () => 'Unlock a second line of goods (logs → crown), which the demand queue can ask for too.',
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
        const seatsBefore = seatCount();
        S.spent += cost;                        // every coin spent here buys demand seats
        entry.buy();
        if (seatCount() > seatsBefore) {
          syncSeats();
          showBanner('New demand seat: ×' + seatMults()[0] + '!', 'art/ui/coin.svg');
        }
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

  /* ---------- easter egg ----------
     Every merge earns screen time: the tier you just made times whatever the demand queue
     was paying for it. Moves that merge nothing pile up in a counter, cashed in the moment
     you make a good you had never made before. */

  const EGG_TAPS = 3;
  const EGG_TAP_WINDOW = 600;

  const EGG = { on: false, pool: [], deck: [], playing: false, misses: 0, queue: [] };

  const eggBar = $('#egg-bar');
  const eggStage = $('#egg-stage');
  const eggTime = $('#egg-time');
  const missCounter = $('#miss-counter');
  const missValue = $('#miss-value');

  let tapCount = 0;
  let tapTimer = null;

  coinsEl.addEventListener('click', () => {
    tapCount++;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => { tapCount = 0; }, EGG_TAP_WINDOW);
    if (tapCount >= EGG_TAPS) {
      tapCount = 0;
      document.body.classList.add('egg');   // palette flips at once, before anything loads
      missCounter.hidden = false;
      renderMissCounter();
      pickZip();
    }
  });

  function renderMissCounter() {
    if (missCounter.hidden) return;
    missValue.textContent = '+' + EGG.misses;
    missCounter.title = 'Moves without a merge: +' + EGG.misses + 's on the next good you have never made';
  }

  function eggOnQuietMove() {
    if (!EGG.on) return;
    EGG.misses++;
    renderMissCounter();
    missCounter.classList.remove('tick');
    void missCounter.offsetWidth;
    missCounter.classList.add('tick');
  }

  function eggOnMerge(tier, demandMult, isNew) {
    if (!EGG.on) return;
    let seconds = tier * demandMult;
    if (isNew) {
      seconds += EGG.misses;
      EGG.misses = 0;
      renderMissCounter();
    }
    if (seconds > 0) EGG.queue.push(seconds);
  }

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

  async function loadZip(file) {
    EGG.on = true;
    missCounter.hidden = false;
    renderMissCounter();
    setBar(0.02);
    let JSZipLib;
    try { JSZipLib = await loadJSZip(); } catch (e) { hideBar(); return; }
    let zip;
    try { zip = await JSZipLib.loadAsync(file); } catch (e) { hideBar(); return; }

    const entries = [];
    zip.forEach((path, entry) => { if (!entry.dir && /\.gif$/i.test(path)) entries.push(entry); });
    if (!entries.length) { hideBar(); return; }

    let done = 0;
    for (const entry of entries) {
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

  async function playEggQueue() {
    if (!EGG.on || EGG.playing) return;
    if (!EGG.pool.length) { EGG.queue.length = 0; return; }
    if (!EGG.queue.length) return;

    EGG.playing = true;
    eggStage.classList.add('show');
    while (EGG.queue.length) {
      const seconds = EGG.queue.shift();
      const url = drawGif();
      if (!url) break;
      const img = document.createElement('img');
      img.src = url;
      img.alt = '';
      eggStage.insertBefore(img, eggTime);
      eggTime.textContent = seconds + 's';
      eggTime.classList.remove('show');
      const label = setTimeout(() => eggTime.classList.add('show'), Math.max(0, seconds * 1000 - 500));
      await wait(seconds * 1000);
      clearTimeout(label);
      eggTime.classList.remove('show');
      img.remove();
    }
    eggStage.classList.remove('show');
    EGG.playing = false;
  }

  /* ---------- wiring ---------- */

  boardEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    tapCell(cellFromPoint(e.clientX, e.clientY));
  });
  boardEl.addEventListener('contextmenu', (e) => e.preventDefault());

  crateBtn.addEventListener('click', unloadCrate);
  shopBtn.addEventListener('click', () => toggleShop(shopEl.classList.contains('hidden')));
  $('#shop-close').addEventListener('click', () => toggleShop(false));
  shopEl.addEventListener('pointerdown', (e) => { if (e.target === shopEl) toggleShop(false); });
  window.addEventListener('resize', () => { sizeBoard(); allItems().forEach(placeItem); });

  if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) {
    document.body.classList.add('capacitor');
  }

  window.addEventListener('pagehide', () => persist(true));
  document.addEventListener('visibilitychange', () => { if (document.hidden) persist(true); });

  buildBoard();
  sizeBoard();
  restore();
  buildShop();
  syncSeats();
  restockCrate();
  renderCrate();

  if (location.search.indexOf('debug') !== -1) {
    window.__mm = {
      S: S, makeItem: makeItem, addCoins: addCoins, reachable: reachable, runCombo: runCombo,
      selectItem: selectItem, tapCell: tapCell, unloadCrate: unloadCrate, restockCrate: restockCrate,
      renderSlots: renderSlots, cycleSlots: cycleSlots, syncSeats: syncSeats, seatMults: seatMults,
      demandPool: demandPool, newSlotEntry: newSlotEntry,
      cratePool: cratePool, drawFromCratePool: drawFromCratePool,
      demandMultiplier: demandMultiplier, restockMs: restockMs, occupancy: occupancy,
      EGG: EGG, loadEggZip: loadZip, drawGif: drawGif, playEggQueue: playEggQueue
    };
  }
})();
