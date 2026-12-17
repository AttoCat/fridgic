import { describe, expect, it } from 'vitest';
import { ACTIVE_STATUSES, ENDED_STATUSES } from './constants';
import { InvalidTransitionError, validateTransition } from './transition';

describe('終了状態への遷移', () => {
  it.each(ACTIVE_STATUSES)('%s から消費・廃棄・棚卸しでclosedにできる', (status) => {
    for (const event of ['consume', 'discard', 'adjust'] as const) {
      expect(() => validateTransition(event, status, 'closed')).not.toThrow();
    }
  });

  it.each(ENDED_STATUSES)('%s から消費・廃棄で在庫を再開できない', (status) => {
    for (const event of ['consume', 'discard'] as const) {
      expect(() => validateTransition(event, status, 'full')).toThrow(InvalidTransitionError);
    }
  });

  it.each(ACTIVE_STATUSES)('棚卸しでclosedから%sに再開できる', (status) => {
    expect(() => validateTransition('adjust', 'closed', status)).not.toThrow();
  });

  it.each([...ACTIVE_STATUSES, 'closed'] as const)(
    '無効化済みロットは棚卸しで%sにできない',
    (status) => {
      expect(() => validateTransition('adjust', 'voided', status)).toThrow(InvalidTransitionError);
    },
  );

  it('棚卸しでclosedを再終了できない', () => {
    expect(() => validateTransition('adjust', 'closed', 'closed')).toThrow(InvalidTransitionError);
  });

  it('終了したロットを誤登録として無効化できる', () => {
    expect(() => validateTransition('void', 'closed', 'voided')).not.toThrow();
  });

  it.each(ACTIVE_STATUSES)('廃棄は全量廃棄（closed）のみで%sには遷移できない', (to) => {
    expect(() => validateTransition('discard', 'full', to)).toThrow(InvalidTransitionError);
  });

  it.each([...ACTIVE_STATUSES, 'closed'] as const)(
    '編集は%sの状態を維持でき、別状態への変更は拒否する',
    (status) => {
      expect(() => validateTransition('edit', status, status)).not.toThrow();
      const other = status === 'closed' ? 'full' : 'closed';
      expect(() => validateTransition('edit', status, other)).toThrow(InvalidTransitionError);
    },
  );

  it('無効化済みロットは編集できない', () => {
    expect(() => validateTransition('edit', 'voided', 'voided')).toThrow(InvalidTransitionError);
  });
});
