export const OPERATION_SOURCES = ['web', 'mcp'] as const;
export type OperationSource = (typeof OPERATION_SOURCES)[number];

export const STOCK_OPERATION_KINDS = [
  'create_stock',
  'edit_lot',
  'consume_stock',
  'discard_stock',
  'adjust_stock',
  'move_lot',
  'split_lot',
  'void_lot',
] as const;
export type StockOperationKind = (typeof STOCK_OPERATION_KINDS)[number];

export const PURCHASE_OPERATION_KINDS = [
  'record_purchase',
  'amend_purchase_item',
  'void_purchase',
] as const;
export type PurchaseOperationKind = (typeof PURCHASE_OPERATION_KINDS)[number];

export const OPERATION_KINDS = [
  ...STOCK_OPERATION_KINDS,
  ...PURCHASE_OPERATION_KINDS,
  'undo',
] as const;

export type OperationKind = (typeof OPERATION_KINDS)[number];

export const isStockOperationKind = (kind: OperationKind): kind is StockOperationKind =>
  (STOCK_OPERATION_KINDS as readonly string[]).includes(kind);
