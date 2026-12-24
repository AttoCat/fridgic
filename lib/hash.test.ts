import { parseCalendarDate, parseInstant } from '@lib/clock';
import { describe, expect, it } from 'vitest';
import { createHash, createRequestHash, verifyHash } from './hash';

describe('createHash', () => {
  it('既知の文字列に対して正しいSHA-256ハッシュを生成する', async () => {
    expect(await createHash('hello')).toBe(
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    );
    expect(await createHash('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('マルチバイト文字でも64文字の16進数ハッシュを生成する', async () => {
    const hash1 = await createHash('ハッシュ');
    const hash2 = await createHash('ハッシュ');
    const hash3 = await createHash('はっしゅ');

    expect(hash1).toMatch(/^[0-9a-f]{64}$/);
    expect(hash1).toBe(hash2);
    expect(hash1).not.toBe(hash3);
  });
});

describe('verifyHash', () => {
  it('一致するハッシュの場合はtrueを返す', async () => {
    const hash = await createHash('payload');
    expect(await verifyHash('payload', hash)).toBe(true);
  });

  it('ペイロードまたはハッシュが異なる場合はfalseを返す', async () => {
    const hash = await createHash('payload');
    expect(await verifyHash('other-payload', hash)).toBe(false);
    expect(await verifyHash('payload', '0'.repeat(64))).toBe(false);
  });
});

describe('createRequestHash', () => {
  it('異なるキー順のJsonオブジェクトで同一ハッシュが生成される', async () => {
    const json1 = { id: 'id', content: 'content' };
    const json2 = { content: 'content', id: 'id' };
    const hash1 = await createRequestHash(json1);
    const hash2 = await createRequestHash(json2);
    expect(hash1).toBe(hash2);
  });

  it('ネストしたオブジェクトのキー順が異なっても同一ハッシュが生成される', async () => {
    const json1 = { a: { x: 1, y: 2 }, b: 3 };
    const json2 = { b: 3, a: { y: 2, x: 1 } };
    expect(await createRequestHash(json1)).toBe(await createRequestHash(json2));
  });

  it('異なるプロパティを持つJsonオブジェクトでは異なるハッシュが生成される', async () => {
    const json1 = { id: 'id1', content: 'content' };
    const json2 = { id: 'id2', content: 'content' };
    const hash1 = await createRequestHash(json1);
    const hash2 = await createRequestHash(json2);
    expect(hash1).not.toBe(hash2);
  });

  it('配列の要素順が異なる場合は異なるハッシュが生成される', async () => {
    const json1 = { items: [1, 2] };
    const json2 = { items: [2, 1] };
    expect(await createRequestHash(json1)).not.toBe(await createRequestHash(json2));
  });

  it('undefinedプロパティの有無に関わらず同一ハッシュが生成される', async () => {
    const json1 = { id: '1', note: undefined };
    const json2 = { id: '1' };
    expect(await createRequestHash(json1)).toBe(await createRequestHash(json2));
  });

  it('CalendarDateやInstantはそのISO文字列と同じハッシュが生成される', async () => {
    const date = parseCalendarDate('2026-12-24');
    const instant = parseInstant('2026-12-24T00:00:00Z');
    expect(await createRequestHash({ expiresOn: date, at: instant })).toBe(
      await createRequestHash({ expiresOn: '2026-12-24', at: '2026-12-24T00:00:00Z' }),
    );
  });
});
