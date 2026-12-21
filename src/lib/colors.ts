export const BIKE_COLORS = [
  '#F97316', // Signal Orange (Host)
  '#06B6D4', // Cyan
  '#10B981', // Emerald
  '#8B5CF6', // Violet
  '#EC4899', // Pink
  '#EAB308', // Amber Gold
  '#3B82F6', // Royal Blue
  '#14B8A6', // Teal
  '#F43F5E', // Rose
  '#84CC16', // Lime
  '#A855F7', // Purple
  '#0EA5E9', // Sky
] as const;

export function colorForBikeNumber(bikeNumber: number): string {
  return BIKE_COLORS[(Math.max(1, bikeNumber) - 1) % BIKE_COLORS.length];
}
