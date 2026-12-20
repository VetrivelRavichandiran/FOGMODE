/**
 * Storage abstraction.
 * DynamoStore is the production implementation (single-table design, GSIs).
 * MemoryStore is used by tests and the local development server only.
 */
export interface StoredItem {
  pk: string;
  sk: string;
  gsi1pk?: string;
  gsi1sk?: string;
  gsi2pk?: string;
  gsi2sk?: string;
  gsi3pk?: string;
  gsi3sk?: string;
  ttl?: number;
  [key: string]: unknown;
}

export type IndexName = 'GSI1' | 'GSI2' | 'GSI3';

export interface QueryOptions {
  skPrefix?: string;
  /** Sort key <= this value. */
  skLte?: string;
  index?: IndexName;
  limit?: number;
  reverse?: boolean;
  /** Filter expression on a top-level attribute equality, applied after the query. */
  filterEquals?: Record<string, unknown>;
}

export interface Store {
  get(pk: string, sk: string): Promise<StoredItem | null>;
  put(item: StoredItem): Promise<void>;
  /** Writes only if the item does not exist. Returns false if it already exists. */
  putIfAbsent(item: StoredItem): Promise<boolean>;
  update(pk: string, sk: string, patch: Record<string, unknown>): Promise<void>;
  delete(pk: string, sk: string): Promise<void>;
  query(pk: string, opts?: QueryOptions): Promise<StoredItem[]>;
  /** Atomically adds 1 to a counter item and returns the new value. Used for rate limiting. */
  addToCounter(pk: string, sk: string, ttlSeconds: number): Promise<number>;
}

export class MemoryStore implements Store {
  private items = new Map<string, StoredItem>();
  private key(pk: string, sk: string) {
    return `${pk}\u0000${sk}`;
  }
  async get(pk: string, sk: string) {
    const item = this.items.get(this.key(pk, sk));
    return item ? structuredClone(item) : null;
  }
  async put(item: StoredItem) {
    this.items.set(this.key(item.pk, item.sk), structuredClone(item));
  }
  async putIfAbsent(item: StoredItem) {
    const k = this.key(item.pk, item.sk);
    if (this.items.has(k)) return false;
    this.items.set(k, structuredClone(item));
    return true;
  }
  async update(pk: string, sk: string, patch: Record<string, unknown>) {
    const existing = this.items.get(this.key(pk, sk));
    if (!existing) throw new Error(`Item not found for update: ${pk} / ${sk}`);
    this.items.set(this.key(pk, sk), structuredClone({ ...existing, ...patch }));
  }
  async delete(pk: string, sk: string) {
    this.items.delete(this.key(pk, sk));
  }
  async addToCounter(pk: string, sk: string, ttlSeconds: number): Promise<number> {
    const k = this.key(pk, sk);
    const existing = this.items.get(k);
    const count = (typeof existing?.count === 'number' ? existing.count : 0) + 1;
    this.items.set(k, { pk, sk, count, ttl: Math.floor(Date.now() / 1000) + ttlSeconds });
    return count;
  }
  async query(pk: string, opts: QueryOptions = {}): Promise<StoredItem[]> {
    const index = opts.index ?? null;
    const pkField = index === 'GSI1' ? 'gsi1pk' : index === 'GSI2' ? 'gsi2pk' : index === 'GSI3' ? 'gsi3pk' : 'pk';
    const skField = index === 'GSI1' ? 'gsi1sk' : index === 'GSI2' ? 'gsi2sk' : index === 'GSI3' ? 'gsi3sk' : 'sk';
    let rows = [...this.items.values()].filter((it) => it[pkField] === pk);
    if (opts.skPrefix) rows = rows.filter((it) => String(it[skField] ?? '').startsWith(opts.skPrefix!));
    if (opts.skLte != null) rows = rows.filter((it) => String(it[skField] ?? '') <= opts.skLte!);
    if (opts.filterEquals) {
      for (const [k, v] of Object.entries(opts.filterEquals)) rows = rows.filter((it) => it[k] === v);
    }
    rows.sort((a, b) => String(a[skField]).localeCompare(String(b[skField])));
    if (opts.reverse) rows.reverse();
    if (opts.limit) rows = rows.slice(0, opts.limit);
    return rows.map((r) => structuredClone(r));
  }
}
