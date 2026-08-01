/* Merge Market — goods and how they move.
   `art` is the file name in art/goods/ (Twemoji SVG, so every device draws the same good). */

const CHAINS = {
  harvest: {
    id: 'harvest',
    name: 'Harvest',
    tiers: [
      { name: 'Wheat',     art: 'wheat',     color: '#f3e3a3' },
      { name: 'Bread',     art: 'bread',     color: '#e0a75a' },
      { name: 'Pastry',    art: 'pastry',    color: '#e8742c' },
      { name: 'Pie',       art: 'pie',       color: '#cf3f3f' },
      { name: 'Cheese',    art: 'cheese',    color: '#f6c92e' },
      { name: 'Honey',     art: 'honey',     color: '#b4772b' },
      { name: 'Olive Oil', art: 'oliveoil',  color: '#8ab33f' },
      { name: 'Wine',      art: 'wine',      color: '#8e3b6b' },
      { name: 'Champagne', art: 'champagne', color: '#3f8fa8' },
      { name: 'Grand Cru', art: 'grandcru',  color: '#6b4fd8' }
    ]
  },
  craft: {
    id: 'craft',
    name: 'Crafts',
    tiers: [
      { name: 'Log',        art: 'log',        color: '#b08553' },
      { name: 'Brick',      art: 'brick',      color: '#c0523a' },
      { name: 'Vase',       art: 'vase',       color: '#d98f6a' },
      { name: 'Mirror',     art: 'mirror',     color: '#9fb8c9' },
      { name: 'Candelabra', art: 'candelabra', color: '#d9b23a' },
      { name: 'Violin',     art: 'violin',     color: '#8e4a2f' },
      { name: 'Watch',      art: 'watch',      color: '#6e7b8c' },
      { name: 'Ring',       art: 'ring',       color: '#e0a3c4' },
      { name: 'Crown',      art: 'crown',      color: '#f2c53d' },
      { name: 'Star Gem',   art: 'stargem',    color: '#59d0e0' }
    ]
  }
};

const MAX_TIER = 10;

/* Movement, chess style. Both chains share the ladder, so it is learnt once.
   `slides` are blocked by whatever stands in the way; `jumps` fly over everything.
   A move may end on an empty cell, or on an identical good — which is a merge. */

const ORTH = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const DIAG = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const ALL8 = ORTH.concat(DIAG);
const KNIGHT = [[-2, -1], [-2, 1], [2, -1], [2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2]];

const MOVES = [
  { label: '1 step straight',      slides: ORTH, range: 1 },
  { label: '1 step diagonal',      slides: DIAG, range: 1 },
  { label: '1 step any way',       slides: ALL8, range: 1 },
  { label: 'knight jump',          jumps: KNIGHT },
  { label: 'up to 2 straight',     slides: ORTH, range: 2 },
  { label: 'up to 2 diagonal',     slides: DIAG, range: 2 },
  { label: 'knight + 1 straight',  jumps: KNIGHT, slides: ORTH, range: 1 },
  { label: 'any distance straight', slides: ORTH, range: 99 },
  { label: 'any distance diagonal', slides: DIAG, range: 99 },
  { label: 'any way, any distance', slides: ALL8, range: 99 }
];

/* tier is 1-based; returns { name, art, color } */
function goodInfo(chainId, tier) {
  return CHAINS[chainId].tiers[tier - 1];
}

function goodSrc(chainId, tier) {
  return 'art/goods/' + goodInfo(chainId, tier).art + '.svg';
}

function moveOf(tier) {
  return MOVES[Math.min(tier, MOVES.length) - 1];
}
