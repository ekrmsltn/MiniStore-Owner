import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { Update } from "grammy/types";
import { inTransaction } from "./db.js";

export interface InboundUpdateJob {
  updateId: string;
  leaseToken: string;
  attempts: number;
  update: Update;
}

interface InboundUpdateRow {
  update_id: string;
  lease_token: string;
  attempts: number;
  update_data: Update;
}

export class InboundUpdateQueue {
  constructor(private readonly pool: Pool) {}

  async enqueue(updates: Update[]): Promise<void> {
    if (updates.length === 0) return;
    await inTransaction(this.pool, async (client) => {
      await client.query(
        `DELETE FROM owner_support.telegram_updates
         WHERE processed_at < now() - interval '30 days'`,
      );
      for (const update of updates) {
        await client.query(
          `INSERT INTO owner_support.telegram_updates (update_id, update_data)
           VALUES ($1, $2::jsonb)
           ON CONFLICT (update_id) DO NOTHING`,
          [update.update_id.toString(), JSON.stringify(update)],
        );
      }
    });
  }

  async claim(): Promise<InboundUpdateJob | null> {
    const leaseToken = randomUUID();
    const result = await this.pool.query<InboundUpdateRow>(
      `WITH next_update AS (
         SELECT update_id
         FROM owner_support.telegram_updates
         WHERE processed_at IS NULL
           AND available_at <= now()
           AND (lease_expires_at IS NULL OR lease_expires_at < now())
         ORDER BY update_id
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       UPDATE owner_support.telegram_updates AS queued
       SET lease_token = $1::uuid,
           lease_expires_at = now() + interval '90 seconds',
           attempts = queued.attempts + 1
       FROM next_update
       WHERE queued.update_id = next_update.update_id
       RETURNING queued.update_id, queued.update_data, queued.attempts,
                 queued.lease_token`,
      [leaseToken],
    );
    const row = result.rows[0];
    return row
      ? {
          updateId: row.update_id,
          leaseToken: row.lease_token,
          attempts: row.attempts,
          update: row.update_data,
        }
      : null;
  }

  async complete(job: InboundUpdateJob): Promise<void> {
    const result = await this.pool.query(
      `UPDATE owner_support.telegram_updates
       SET processed_at = now(), update_data = NULL,
           lease_token = NULL, lease_expires_at = NULL, last_error = NULL
       WHERE update_id = $1 AND lease_token = $2 AND processed_at IS NULL`,
      [job.updateId, job.leaseToken],
    );
    if (result.rowCount !== 1) {
      throw new Error("Inbound update lease was lost before completion");
    }
  }

  async retry(
    job: InboundUpdateJob,
    errorCode: string,
    delayMs: number,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE owner_support.telegram_updates
       SET available_at = now() + ($3 * interval '1 millisecond'),
           lease_token = NULL, lease_expires_at = NULL, last_error = $4
       WHERE update_id = $1 AND lease_token = $2 AND processed_at IS NULL`,
      [job.updateId, job.leaseToken, delayMs, errorCode.slice(0, 100)],
    );
  }
}
