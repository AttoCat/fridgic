import { describe, expect, it } from 'vitest';
import { idSchema } from './id';

describe('idSchema', () => {
  const TestIdSchema = idSchema<'Test'>();

  it.each(['', ' ', '   \t\n'])('空文字や空白のみのIDを拒否する: %j', (value) => {
    expect(TestIdSchema.safeParse(value).success).toBe(false);
  });

  it('有効なIDは元の文字列を保持したままパースする', () => {
    expect(TestIdSchema.parse(' id-1 ')).toBe(' id-1 ');
  });
});
