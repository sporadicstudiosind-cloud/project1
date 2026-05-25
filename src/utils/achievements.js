export const ACHIEVEMENTS = [
  {
    id:          'first_words',
    title:       'First Words',
    description: 'Send your first 10 messages',
    milestone:   10,
    points:      50,
    icon:        '💬',
    rarity:      'common',
    color:       '#78909c',
  },
  {
    id:          'getting_started',
    title:       'Getting Started',
    description: 'Reach 20 messages sent',
    milestone:   20,
    points:      75,
    icon:        '🚀',
    rarity:      'common',
    color:       '#66bb6a',
  },
  {
    id:          'regular',
    title:       'Regular',
    description: 'Send 30 messages',
    milestone:   30,
    points:      100,
    icon:        '⭐',
    rarity:      'common',
    color:       '#ffca28',
  },
  {
    id:          'chatterbox',
    title:       'Chatterbox',
    description: 'Send 50 messages',
    milestone:   50,
    points:      150,
    icon:        '📣',
    rarity:      'uncommon',
    color:       '#42a5f5',
  },
  {
    id:          'enthusiast',
    title:       'Enthusiast',
    description: 'Send 75 messages',
    milestone:   75,
    points:      200,
    icon:        '🔥',
    rarity:      'uncommon',
    color:       '#ef6c00',
  },
  {
    id:          'centurion',
    title:       'Centurion',
    description: 'Send 100 messages — legend tier begins',
    milestone:   100,
    points:      300,
    icon:        '💯',
    rarity:      'rare',
    color:       '#ab47bc',
  },
  {
    id:          'veteran',
    title:       'Veteran',
    description: 'Send 150 messages',
    milestone:   150,
    points:      500,
    icon:        '🎖️',
    rarity:      'rare',
    color:       '#5c6bc0',
  },
  {
    id:          'legend',
    title:       'Legend',
    description: 'Send 200 messages — you are unstoppable',
    milestone:   200,
    points:      1000,
    icon:        '👑',
    rarity:      'legendary',
    color:       '#ffd700',
  },
];

export const MILESTONES = ACHIEVEMENTS.map((a) => a.milestone);

export function getAchievementForMilestone(count) {
  return ACHIEVEMENTS.find((a) => a.milestone === count) ?? null;
}

export function getNextMilestone(count) {
  return MILESTONES.find((m) => m > count) ?? null;
}

export function getTotalPointsForAchievements(unlockedIds) {
  return ACHIEVEMENTS
    .filter((a) => unlockedIds.includes(a.id))
    .reduce((sum, a) => sum + a.points, 0);
}

export const RARITY_COLORS = {
  common:    '#78909c',
  uncommon:  '#42a5f5',
  rare:      '#ab47bc',
  legendary: '#ffd700',
};
