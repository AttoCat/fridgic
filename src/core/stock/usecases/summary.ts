export const summarizeFoodNames = (foodNames: readonly string[], actionLabel: string): string => {
  const uniqueNames = [...new Set(foodNames)];
  if (uniqueNames.length === 0) return actionLabel;
  if (uniqueNames.length === 1) return `${uniqueNames[0]}を${actionLabel}`;
  if (uniqueNames.length === 2) return `${uniqueNames[0]}・${uniqueNames[1]}を${actionLabel}`;
  return `${uniqueNames[0]} ほか${uniqueNames.length - 1}種類を${actionLabel}`;
};
