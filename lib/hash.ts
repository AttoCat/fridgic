import stringify from 'fast-json-stable-stringify';

const encoder = new TextEncoder();

export const createHash = async (payload: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(payload));

  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
};

export const verifyHash = async (payload: string, expectedHash: string): Promise<boolean> => {
  return (await createHash(payload)) === expectedHash;
};

export const createRequestHash = (payload: unknown): Promise<string> => {
  return createHash(stringify(payload));
};
