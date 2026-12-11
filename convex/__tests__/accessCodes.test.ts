import { describe, it, expect } from 'vitest';
import { requestAccess, list } from '../accessCodes';
const handler = (fn: unknown) => (fn as { _handler: (ctx: any, args: any) => Promise<any> })._handler;
function context(identity: any = null) {
  const rows: any[] = [];
  const db = {
    query: () => ({ withIndex: (_name: string, select: (q: any) => any) => {
      const tests: ((row: any) => boolean)[] = [];
      const index = {
        eq: (key: string, value: any) => { tests.push(row => row[key] === value); return index; },
        gt: (key: string, value: any) => { tests.push(row => row[key] > value); return index; },
      };
      select(index);
      const matches = () => rows.filter(row => tests.every(test => test(row)));
      return { first: async () => matches()[0] ?? null, take: async (n: number) => matches().slice(0, n) };
    }, take: async (n: number) => rows.slice(0, n) }),
    insert: async (_t: string, data: any) => { rows.push(data); },
  };
  return { rows, db, auth: { getUserIdentity: async () => identity } };
}
describe('requestAccess flood cap', () => {
  it('refuses new requests past 30 in the last hour, keeps answering a known address', async () => {
    const ctx = context();
    for (let i = 0; i < 30; i++) await handler(requestAccess)(ctx, { email: `a${i}@x.fr` });
    await expect(handler(requestAccess)(ctx, { email: 'late@x.fr' })).rejects.toBeDefined();
    expect(await handler(requestAccess)(ctx, { email: 'a1@x.fr' })).toEqual({ success: true });
    expect(ctx.rows).toHaveLength(30);
  });
});
describe('admin needs a verified e-mail', () => {
  it('hides the list from an unverified admin address', async () => {
    expect(await handler(list)(context({ email: 'joaudran@gmail.com', emailVerified: false }), {})).toEqual([]);
    expect(await handler(list)(context({ email: 'joaudran@gmail.com' }), {})).toEqual([]);
  });
});
