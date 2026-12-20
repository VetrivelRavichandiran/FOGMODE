/** DynamoDB single-table store (production). See docs/DATABASE.md for the key design. */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { QueryOptions, Store, StoredItem } from './store.js';

const GSIS: Record<string, { pk: string; sk: string; name: string }> = {
  GSI1: { pk: 'gsi1pk', sk: 'gsi1sk', name: 'GSI1' },
  GSI2: { pk: 'gsi2pk', sk: 'gsi2sk', name: 'GSI2' },
  GSI3: { pk: 'gsi3pk', sk: 'gsi3sk', name: 'GSI3' },
};

export class DynamoStore implements Store {
  private readonly doc: DynamoDBDocumentClient;
  constructor(
    private readonly tableName: string,
    client?: DynamoDBDocumentClient,
  ) {
    this.doc = client ?? DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  }

  async get(pk: string, sk: string): Promise<StoredItem | null> {
    // Strongly consistent read: journey ownership, alert dedupe and evaluation state must not lag writes.
    const res = await this.doc.send(new GetCommand({ TableName: this.tableName, Key: { pk, sk }, ConsistentRead: true }));
    return (res.Item as StoredItem | undefined) ?? null;
  }

  async put(item: StoredItem): Promise<void> {
    await this.doc.send(new PutCommand({ TableName: this.tableName, Item: item }));
  }

  async putIfAbsent(item: StoredItem): Promise<boolean> {
    try {
      await this.doc.send(new PutCommand({ TableName: this.tableName, Item: item, ConditionExpression: 'attribute_not_exists(pk) AND attribute_not_exists(sk)' }));
      return true;
    } catch (err) {
      if (err && typeof err === 'object' && (err as { name?: string }).name === 'ConditionalCheckFailedException') return false;
      throw err;
    }
  }

  async update(pk: string, sk: string, patch: Record<string, unknown>): Promise<void> {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
    if (!entries.length) return;
    const names: Record<string, string> = {};
    const values: Record<string, unknown> = {};
    const sets: string[] = [];
    entries.forEach(([k, v], i) => {
      names[`#n${i}`] = k;
      values[`:v${i}`] = v;
      sets.push(`#n${i} = :v${i}`);
    });
    await this.doc.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { pk, sk },
        UpdateExpression: `SET ${sets.join(', ')}`,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ConditionExpression: 'attribute_exists(pk)',
      }),
    );
  }

  async delete(pk: string, sk: string): Promise<void> {
    await this.doc.send(new DeleteCommand({ TableName: this.tableName, Key: { pk, sk } }));
  }

  async addToCounter(pk: string, sk: string, ttlSeconds: number): Promise<number> {
    const res = await this.doc.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { pk, sk },
        UpdateExpression: 'ADD #c :one SET #ttl = if_not_exists(#ttl, :ttl)',
        ExpressionAttributeNames: { '#c': 'count', '#ttl': 'ttl' },
        ExpressionAttributeValues: { ':one': 1, ':ttl': Math.floor(Date.now() / 1000) + ttlSeconds },
        ReturnValues: 'ALL_NEW',
      }),
    );
    const count = res.Attributes?.count;
    return typeof count === 'number' ? count : 1;
  }

  async query(pk: string, opts: QueryOptions = {}): Promise<StoredItem[]> {
    const gsi = opts.index ? GSIS[opts.index] : null;
    const pkField = gsi ? gsi.pk : 'pk';
    const skField = gsi ? gsi.sk : 'sk';
    const names: Record<string, string> = { '#pk': pkField, '#sk': skField };
    const values: Record<string, unknown> = { ':pk': pk };
    let cond = '#pk = :pk';
    if (opts.skPrefix) {
      names['#skp'] = skField;
      values[':prefix'] = opts.skPrefix;
      cond += ' AND begins_with(#skp, :prefix)';
    } else if (opts.skLte != null) {
      values[':lte'] = opts.skLte;
      cond += ' AND #sk <= :lte';
    }
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: gsi?.name,
        KeyConditionExpression: cond,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ScanIndexForward: !opts.reverse,
        Limit: opts.limit,
      }),
    );
    let items = (res.Items ?? []) as StoredItem[];
    if (opts.filterEquals) {
      items = items.filter((it) => Object.entries(opts.filterEquals!).every(([k, v]) => it[k] === v));
    }
    return items;
  }
}
