import { z } from 'zod';

declare const idBrand: unique symbol;

export type Id<Entity extends string> = string & {
  readonly [idBrand]: Entity;
};

export const generateId = <Entity extends string>(): Id<Entity> =>
  crypto.randomUUID() as Id<Entity>;

export const idSchema = <T extends string>() =>
  z
    .string()
    .refine((v) => v.trim().length > 0, { message: 'ID must not be empty' })
    .transform((v) => v as Id<T>);
