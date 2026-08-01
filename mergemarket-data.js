/* Merge Market — tier tables for the good chains.
   Each chain is a ladder of 10 goods; merging two identical goods yields the next one up.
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

/* tier is 1-based; returns { name, art, color } */
function goodInfo(chainId, tier) {
  return CHAINS[chainId].tiers[tier - 1];
}

function goodSrc(chainId, tier) {
  return 'art/goods/' + goodInfo(chainId, tier).art + '.svg';
}
