// Migration 0033 over rows written before it.
import { expect, test } from 'bun:test';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('0033 keeps existing accounts, positions and orders unleveraged and reconciled', async () => {
  const source = new URL('../../drizzle', import.meta.url).pathname;
  const before = mkdtempSync(join(tmpdir(), 'before-0033-'));
  cpSync(source, before, { recursive: true });
  const journal = JSON.parse(readFileSync(join(before, 'meta/_journal.json'), 'utf8'));
  journal.entries = journal.entries.filter((e: { idx: number }) => e.idx < 33);
  writeFileSync(join(before, 'meta/_journal.json'), JSON.stringify(journal));

  const client = new PGlite({ extensions: { pgcrypto } });
  const db = drizzle(client);
  try {
    await migrate(db, { migrationsFolder: before });
    // Only what the paper tables reference; foreign keys are off so no other rows are needed.
    await client.exec(`
      SET session_replication_role = replica;
      INSERT INTO paper_accounts (id, user_id, name, initial_balance, current_balance, reserved_balance)
        VALUES ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002', 'old', 10000, 9995, 5000);
      INSERT INTO paper_positions (paper_account_id, symbol_id, side, quantity, average_entry_price, collateral, status)
        VALUES ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000003', 'LONG', 0.1, 50000, 5000, 'OPEN');
      INSERT INTO paper_orders (paper_account_id, user_id, symbol_id, side, order_type, quantity, price, status, time_in_force)
        VALUES ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000003', 'SELL', 'LIMIT', 0.1, 60000, 'OPEN', 'GTC');
      SET session_replication_role = DEFAULT;
    `);
    await migrate(db, { migrationsFolder: source });
    const one = async (sql: string) => (await client.query<Record<string, unknown>>(sql)).rows[0]!;
    expect(await one('SELECT forex_leverage, crypto_leverage, account_type, margin_call_at, total_swap::int AS swap, current_balance::int AS cash FROM paper_accounts'))
      .toEqual({ forex_leverage: 10, crypto_leverage: 1, account_type: 'STANDARD', margin_call_at: null, swap: 0, cash: 9995 });
    expect(await one('SELECT leverage, cost_basis = collateral AS cost, collateral::int AS collateral, swap::int AS swap, swap_through FROM paper_positions'))
      .toEqual({ leverage: 1, cost: true, collateral: 5000, swap: 0, swap_through: null });
    expect(await one('SELECT status, time_in_force, expires_at, stop_loss, parent_order_id FROM paper_orders'))
      .toEqual({ status: 'OPEN', time_in_force: 'GTC', expires_at: null, stop_loss: null, parent_order_id: null });
  } finally {
    await client.close();
    rmSync(before, { recursive: true, force: true });
  }
}, 60_000);
