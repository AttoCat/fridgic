export const EVENT_TYPES = [
  'purchase',
  'split',
  'adjust',
  'consume',
  'move',
  'discard',
  'void',
  'undo',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const DISCARD_REASONS = ['expired', 'spoiled', 'leftover', 'other'] as const;
export type DiscardReason = (typeof DISCARD_REASONS)[number];

export const ADJUST_REASONS = [
  'forgot_to_record',
  'consumption_mistake',
  'count_error',
  'reconciliation',
  'other',
] as const;
export type AdjustReason = (typeof ADJUST_REASONS)[number];
