/**
 * Supabase (Postgres + PostgREST) store.
 * Uses one generic table, fogmode_items, with the same pk/sk/gsi shape as the
 * DynamoDB single-table design so the rest of the backend is unchanged.
 * All access uses the service role key; row level security is not required.
 */
import type { QueryOptions, Store, StoredItem } from './store.js';

function enc(v: unknown): string {
  return encodeURIComponent(String(v));
}

function rowToItem(row: Record<string, unknown>): StoredItem {
  const { pk, sk, gsi1pk, gsi1sk, gsi2pk, gsi2sk, gsi3pk, gsi3sk, ttl, payload } = row;
  const item: StoredItem = { pk: String(pk), sk: String(sk) };
  if (gsi1pk != null) item.gsi1pk = String(gsi1pk);
  if (gsi1sk != null) item.gsi1sk = String(gsi1sk);
  if (gsi2pk != null) item.gsi2pk = String(gsi2pk);
  if (gsi2sk != null) item.gsi2sk = String(gsi2sk);
  if (gsi3pk != null) item.gsi3pk = String(gsi3pk);
  if (gsi3sk != null) item.gsi3sk = String(gsi3sk);
  if (ttl != null) item.ttl = Number(ttl);
  if (payload && typeof payload === 'object') Object.assign(item, payload as Record<string, unknown>);
  return item;
}

function split(item: StoredItem): Record<string, unknown> {
  const { pk, sk, gsi1pk, gsi1sk, gsi2pk, gsi2sk, gsi3pk, gsi3sk, ttl, ...rest } = item;
  return {
    pk, sk,
    gsi1pk: gsi1pk ?? null,
    gsi1sk: gsi1sk ?? null,
    gsi2pk: gsi2pk ?? null,
    gsi2sk: gsi2sk ?? null,
    gsi3pk: gsi3pk ?? null,
    gsi3sk: gsi3sk ?? null,
    ttl: ttl ?? null,
    payload: rest,
  };
}

export class SupabaseStore implements Store {
  constructor(private readonly url: string, private readonly serviceRoleKey: string) {}

  private base(): string {
    return `${this.url.replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '')}/rest/v1`;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      apikey: this.serviceRoleKey,
      Authorization: `Bearer ${this.serviceRoleKey}`,
      'Content-Type': 'application/json',
      ...extra,
    };
  }

  private async fail(res: Response, action: string): Promise<never> {
    const text = await res.text().catch(() => '');
    throw new Error(`Supabase ${action} failed (${res.status}): ${text.slice(0, 300)}`);
  }

  async get(pk: string, sk: string): Promise<StoredItem | null> {
    const res = await fetch(`${this.base()}/fogmode_items?pk=eq.${enc(pk)}&sk=eq.${enc(sk)}&select=*`, { headers: this.headers() });
    if (!res.ok) await this.fail(res, 'get');
    const rows = (await res.json()) as Record<string, unknown>[];
    return rows.length ? rowToItem(rows[0]) : null;
  }

  async put(item: StoredItem): Promise<void> {
    const res = await fetch(`${this.base()}/fogmode_items`, {
      method: 'POST',
      headers: this.headers({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
      body: JSON.stringify(split(item)),
    });
    if (!res.ok) await this.fail(res, 'put');
  }

  async putIfAbsent(item: StoredItem): Promise<boolean> {
    const res = await fetch(`${this.base()}/fogmode_items`, {
      method: 'POST',
      headers: this.headers({ Prefer: 'return=minimal' }),
      body: JSON.stringify(split(item)),
    });
    if (res.status === 409) return false;
    if (!res.ok) await this.fail(res, 'putIfAbsent');
    return true;
  }

  async update(pk: string, sk: string, patch: Record<string, unknown>): Promise<void> {
    const existing = await this.get(pk, sk);
    if (!existing) throw new Error(`Item not found for update: ${pk} / ${sk}`);
    const merged: StoredItem = { ...existing };
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) (merged as Record<string, unknown>)[k] = v;
    }
    await this.put(merged);
  }

  async delete(pk: string, sk: string): Promise<void> {
    const res = await fetch(`${this.base()}/fogmode_items?pk=eq.${enc(pk)}&sk=eq.${enc(sk)}`, {
      method: 'DELETE',
      headers: this.headers({ Prefer: 'return=minimal' }),
    });
    if (!res.ok) await this.fail(res, 'delete');
  }

  async query(pk: string, opts: QueryOptions = {}): Promise<StoredItem[]> {
    const index = opts.index ?? null;
    const pkCol = index === 'GSI1' ? 'gsi1pk' : index === 'GSI2' ? 'gsi2pk' : index === 'GSI3' ? 'gsi3pk' : 'pk';
    const skCol = index === 'GSI1' ? 'gsi1sk' : index === 'GSI2' ? 'gsi2sk' : index === 'GSI3' ? 'gsi3sk' : 'sk';
    const params: string[] = [`select=*`, `${pkCol}=eq.${enc(pk)}`];
    if (opts.skPrefix) params.push(`${skCol}=like.${enc(opts.skPrefix + '%')}`);
    else if (opts.skLte != null) params.push(`${skCol}=lte.${enc(String(opts.skLte))}`);
    params.push(`order=${skCol}.${opts.reverse ? 'desc' : 'asc'}`);
    if (opts.limit) params.push(`limit=${opts.limit}`);
    const res = await fetch(`${this.base()}/fogmode_items?${params.join('&')}`, { headers: this.headers() });
    if (!res.ok) await this.fail(res, 'query');
    let items = ((await res.json()) as Record<string, unknown>[]).map(rowToItem);
    if (opts.filterEquals) {
      items = items.filter((it) => Object.entries(opts.filterEquals!).every(([k, v]) => (it as Record<string, unknown>)[k] === v));
    }
    return items;
  }

  async addToCounter(pk: string, sk: string, ttlSeconds: number): Promise<number> {
    const ttl = Math.floor(Date.now() / 1000) + ttlSeconds;
    const res = await fetch(`${this.base()}/rpc/increment_counter`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ p_pk: pk, p_sk: sk, p_ttl: ttl }),
    });
    if (!res.ok) await this.fail(res, 'addToCounter');
    const data = await res.json();
    if (typeof data === 'number') return data;
    if (Array.isArray(data) && typeof data[0] === 'number') return data[0];
    if (data && typeof data === 'object' && typeof (data as { increment_counter?: unknown }).increment_counter === 'number') {
      return (data as { increment_counter: number }).increment_counter;
    }
    return 1;
  }
}
