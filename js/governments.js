// Government definitions. Passives change the economy and army;
// abilities are the special powers each system unlocks.
//
// Ability categories map to co-op roles:
//   state    -> Head of State (leader)
//   military -> General
//   economy  -> Minister of Economy

export const ROLES = {
  leader: { name: 'Head of State', short: 'Leader', icon: '👑', desc: 'Diplomacy, government reform, state powers. Can command armies.' },
  general: { name: 'General', short: 'General', icon: '🎖️', desc: 'Commands armies and military powers.' },
  minister: { name: 'Minister of Economy', short: 'Minister', icon: '💰', desc: 'Treasury, region upgrades, economic powers.' },
};

export const CATEGORY_ROLE = { state: 'leader', military: 'general', economy: 'minister' };

export const GOVS = {
  communism: {
    name: 'Communism',
    adjective: 'Communist',
    titles: ["People's Republic of", 'Union of', 'Socialist Republic of'],
    icon: '☭',
    tagline: 'The many over the few. Huge armies, thin wallets.',
    passives: { troopMul: 1.35, goldMul: 0.7, capMul: 1.25, attackMul: 1.0, defenseMul: 1.1, speedMul: 1.0, stabilityTarget: 58 },
    perks: ['+35% troop production', '+25% region troop cap', '+10% defense', '−30% gold income', 'Farms and towns produce as much as cities'],
    abilities: [
      { id: 'fiveYearPlan', name: 'Five-Year Plan', icon: '🏗️', category: 'economy', cost: 150, cooldown: 75, desc: 'Double troop and gold production for 30s. −6 stability.' },
      { id: 'massMobilization', name: 'Mass Mobilization', icon: '📣', category: 'military', cost: 100, cooldown: 60, desc: 'Every region instantly gains +25% troops. −8 stability.' },
      { id: 'propaganda', name: 'Revolutionary Propaganda', icon: '📻', category: 'state', cost: 120, cooldown: 40, target: 'foreignAdjacent', desc: 'Incite a bordering region. Weak or unhappy regions defect to you; strong ones lose 30% troops.' },
      { id: 'purge', name: 'Party Purge', icon: '🧹', category: 'state', cost: 0, cooldown: 90, desc: '+25 stability, but every region loses 15% troops.' },
    ],
  },
  capitalism: {
    name: 'Capitalism',
    adjective: 'Capitalist',
    titles: ['Federation of', 'Republic of', 'United States of'],
    icon: '$',
    tagline: 'Money talks. Buy armies, buy land, buy loyalty.',
    passives: { troopMul: 0.85, goldMul: 1.8, capMul: 1.0, attackMul: 1.0, defenseMul: 1.0, speedMul: 1.05, stabilityTarget: 66 },
    perks: ['+80% gold income', '−15% troop production', 'Elections every 3 minutes: high stability pays, low stability hurts', 'Can buy regions outright'],
    abilities: [
      { id: 'mercenaries', name: 'Hire Mercenaries', icon: '🪖', category: 'military', cost: 120, cooldown: 20, target: 'own', desc: 'Drop 40 troops (+6 per minute of game time) into one of your regions.' },
      { id: 'bribe', name: 'Buy Region', icon: '🤝', category: 'economy', cost: 0, cooldown: 30, target: 'foreignAdjacent', desc: 'Purchase a bordering region. Price: 4 gold per troop (neutral) or 9 per troop (rival). Not capitals.' },
      { id: 'stimulus', name: 'Stimulus Package', icon: '📈', category: 'economy', cost: 200, cooldown: 70, desc: '+20 stability and +50% production for 30s.' },
      { id: 'tradeDeal', name: 'Trade Deal', icon: '🚢', category: 'state', cost: 60, cooldown: 60, target: 'foreign', desc: 'Target a nation. At war: buys a 90s ceasefire. At peace: both get +40% gold for 90s.' },
    ],
  },
  empire: {
    name: 'Empire',
    adjective: 'Imperial',
    titles: ['Empire of', 'Kingdom of', 'Imperium of'],
    icon: '♛',
    tagline: 'Glory through conquest. Fast, hard-hitting legions.',
    passives: { troopMul: 1.0, goldMul: 1.0, capMul: 1.1, attackMul: 1.25, defenseMul: 1.0, speedMul: 1.3, stabilityTarget: 60 },
    perks: ['+25% attack strength', '+30% army speed', 'Capital defends at 2× (instead of 1.5×)', 'Overextension: stability falls as the empire grows'],
    abilities: [
      { id: 'conscription', name: 'Imperial Conscription', icon: '⚔️', category: 'military', cost: 80, cooldown: 45, desc: 'Capital +50 troops and every region +15%.' },
      { id: 'grandMarch', name: 'Grand March', icon: '🐎', category: 'military', cost: 120, cooldown: 60, desc: 'For 20s armies move 60% faster and hit 25% harder.' },
      { id: 'royalGuard', name: 'Royal Guard', icon: '🛡️', category: 'state', cost: 100, cooldown: 80, desc: 'Your capital defends at 4× strength for 25s.' },
      { id: 'provincialTax', name: 'Provincial Tax', icon: '🏺', category: 'economy', cost: 0, cooldown: 50, desc: 'Squeeze the provinces: +15 gold per region you own. −6 stability.' },
      { id: 'tribute', name: 'Demand Tribute', icon: '📜', category: 'state', cost: 0, cooldown: 60, target: 'foreignAdjacent', desc: 'If your army is 1.6× theirs, a bordering rival region submits (AI) or they pay 25% of their gold (players). Failure: −10 stability.' },
    ],
  },
};

// Actions every government can take.
export const COMMON = {
  fort: { name: 'Fortify', icon: '🏰', category: 'economy', baseCost: 60, max: 3, desc: '+35% defense per level.' },
  dev: { name: 'Develop', icon: '🏭', category: 'economy', baseCost: 80, max: 3, desc: '+30% troops and gold per level.' },
  reform: { name: 'Change Government', icon: '🔄', category: 'state', cost: 250, cooldown: 150, desc: 'Switch ideology. −25 stability.' },
};

export function findAbility(gov, id) {
  return GOVS[gov].abilities.find((a) => a.id === id);
}
