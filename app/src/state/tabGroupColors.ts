export const TAB_GROUP_COLORS = ['green', 'blue', 'purple', 'pink', 'red', 'orange', 'yellow', 'gray'] as const;
export type TabGroupColor = typeof TAB_GROUP_COLORS[number];

export const TAB_GROUP_COLOR_LABELS: Record<TabGroupColor, string> = {
  green: '초록', blue: '파랑', purple: '보라', pink: '분홍',
  red: '빨강', orange: '주황', yellow: '노랑', gray: '회색',
};

export function isTabGroupColor(value: unknown): value is TabGroupColor {
  return typeof value === 'string' && (TAB_GROUP_COLORS as readonly string[]).includes(value);
}

/** Least-used palette color; ties resolve in palette order so creation is deterministic. */
export function nextTabGroupColor(groups: readonly { color?: TabGroupColor }[] = []): TabGroupColor {
  const counts = new Map<TabGroupColor, number>();
  for (const group of groups) if (group.color) counts.set(group.color, (counts.get(group.color) ?? 0) + 1);
  let best: TabGroupColor = TAB_GROUP_COLORS[0];
  for (const color of TAB_GROUP_COLORS) if ((counts.get(color) ?? 0) < (counts.get(best) ?? 0)) best = color;
  return best;
}
