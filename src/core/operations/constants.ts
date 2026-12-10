export const OPERATION_SOURCES = ['web', 'mcp'] as const;
export type OperationSource = (typeof OPERATION_SOURCES)[number];

export const OPERATION_KINDS = [
  // Stock
  'create_stock',
  'consume_stock',
  'discard_stock',
  'adjust_stock',
  'move_lot',
  'split_lot',
  'void_lot',

  // Purchases
  'record_purchase',
  'amend_purchase_item',
  'void_purchase',

  // Operations
  'undo',
] as const;

export type OperationKind = (typeof OPERATION_KINDS)[number];
