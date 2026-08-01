/* Merge Market — tier tables for the good chains.
   Each chain is a ladder of 10 goods; merging two identical goods yields the next one up. */

const CHAINS = {
  harvest: {
    id: 'harvest',
    name: 'Harvest',
    tiers: [
      { name: 'Wheat',     icon: '🌾', color: '#f3e3a3' },
      { name: 'Bread',     icon: '🍞', color: '#e0a75a' },
      { name: 'Pastry',    icon: '🥐', color: '#e8742c' },
      { name: 'Pie',       icon: '🥧', color: '#cf3f3f' },
      { name: 'Cheese',    icon: '🧀', color: '#f6c92e' },
      { name: 'Honey',     icon: '🍯', color: '#b4772b' },
      { name: 'Olive Oil', icon: '🫒', color: '#8ab33f' },
      { name: 'Wine',      icon: '🍷', color: '#8e3b6b' },
      { name: 'Champagne', icon: '🍾', color: '#3f8fa8' },
      { name: 'Grand Cru', icon: '🏆', color: '#6b4fd8' }
    ]
  },
  craft: {
    id: 'craft',
    name: 'Crafts',
    tiers: [
      { name: 'Log',        icon: '🪵', color: '#b08553' },
      { name: 'Brick',      icon: '🧱', color: '#c0523a' },
      { name: 'Vase',       icon: '🏺', color: '#d98f6a' },
      { name: 'Mirror',     icon: '🪞', color: '#9fb8c9' },
      { name: 'Candelabra', icon: '🕯️', color: '#d9b23a' },
      { name: 'Violin',     icon: '🎻', color: '#8e4a2f' },
      { name: 'Watch',      icon: '⌚', color: '#6e7b8c' },
      { name: 'Ring',       icon: '💍', color: '#e0a3c4' },
      { name: 'Crown',      icon: '👑', color: '#f2c53d' },
      { name: 'Star Gem',   icon: '💎', color: '#59d0e0' }
    ]
  }
};

const MAX_TIER = 10;

/* tier is 1-based; returns { name, icon, color } */
function goodInfo(chainId, tier) {
  return CHAINS[chainId].tiers[tier - 1];
}
