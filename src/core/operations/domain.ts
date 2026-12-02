import { idSchema, type Id } from '@lib/id';

export type OperationId = Id<'OperationId'>;
export const OperationIdSchema = idSchema<'OperationId'>();
