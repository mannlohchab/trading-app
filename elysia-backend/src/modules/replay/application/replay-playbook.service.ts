// Playbooks: named setups (with a checklist) that trades are tagged with. Per user, not per session.
import { notFound } from '../domain/errors';
import { createReplayPlaybookSchema, parseBody, patchReplayPlaybookSchema } from '../domain/replay-session';
import type { ReplayPlaybookRecord, ReplayPlaybookRepository } from './ports';

const view = (row: ReplayPlaybookRecord) => ({
  id: row.id,
  name: row.name,
  description: row.description,
  checklist: row.checklist,
  created_at: row.createdAt.getTime(),
  updated_at: row.updatedAt.getTime(),
});

export class ReplayPlaybookService {
  constructor(private readonly playbooks: ReplayPlaybookRepository) {}

  async list(userId: string) {
    return (await this.playbooks.list(userId)).map(view);
  }

  async create(userId: string, body: unknown) {
    const input = parseBody(createReplayPlaybookSchema, body);
    return view(await this.playbooks.create({
      userId, name: input.name, description: input.description ?? null, checklist: input.checklist,
    }));
  }

  async patch(userId: string, id: string, body: unknown) {
    const row = await this.playbooks.update(userId, id, parseBody(patchReplayPlaybookSchema, body));
    if (!row) throw notFound();
    return view(row);
  }

  async remove(userId: string, id: string) {
    if (!(await this.playbooks.delete(userId, id))) throw notFound();
    return { ok: true };
  }
}
