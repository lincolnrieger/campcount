import { Hono } from 'hono';
import { z } from 'zod';
import { isEditable } from '../../shared/lifecycle';
import type { AppContext, AppEnv } from '../context';
import { parseBody, requirePermission, requireUser } from '../context';
import { conflict, notFound } from '../lib/errors';
import { nowIso } from '../lib/time';
import { seal } from '../lib/vault';
import { auditStatement } from '../services/audit';
import { getEventRow } from './events';

/**
 * Notes about one person, added on the spot: an early pickup (who's
 * collecting them, and when) or anything else ("borrowed a hat"). They show
 * on the person's page and in Reports › Notes. The text is encrypted.
 */
export const noteRoutes = new Hono<AppEnv>();

const uuid = z.uuid();
const noteKind = z.enum(['pickup', 'note']);
const bodyText = z.string().trim().min(1, 'Write the note').max(500, 'Keep it under 500 characters');
const when = z.iso.datetime({ offset: true }).nullable().optional();

export interface NoteRow {
  id: string;
  registration_id: string;
  kind: 'pickup' | 'note';
  body: string;
  due_at: string | null;
  done_at: string | null;
  created_at: string;
  author: string | null;
}

export const noteJson = (n: NoteRow) => ({
  id: n.id,
  registrationId: n.registration_id,
  kind: n.kind,
  body: n.body,
  dueAt: n.due_at,
  doneAt: n.done_at,
  createdAt: n.created_at,
  by: n.author ?? '',
});

const NOTE_SELECT = `SELECT n.id, n.registration_id, n.kind, n.body, n.due_at, n.done_at, n.created_at, u.display_name AS author
                       FROM person_notes n LEFT JOIN users u ON u.id = n.created_by`;

/** One person's notes, early pickups first, then newest first. */
export async function notesFor(db: D1Database, eventId: string, registrationId: string) {
  const { results } = await db
    .prepare(`${NOTE_SELECT} WHERE n.event_id = ? AND n.registration_id = ? ORDER BY n.kind = 'note', n.created_at DESC`)
    .bind(eventId, registrationId)
    .all<NoteRow>();
  return results.map(noteJson);
}

async function editableEvent(c: AppContext, eventId: string) {
  const event = await getEventRow(c.env.DB, eventId);
  if (!event) throw notFound();
  if (!isEditable(event.status)) throw conflict('This event is closed. Reopen it to change notes.');
}

/** Every note on the camp, with who it's about, for Reports › Notes. */
noteRoutes.get('/notes', async (c) => {
  const eventId = c.req.param('eventId')!;
  requirePermission(c, 'roster.view', { eventId });
  const { results } = await c.env.DB.prepare(
    `SELECT n.id, n.registration_id, n.kind, n.body, n.due_at, n.done_at, n.created_at, u.display_name AS author,
            p.first_name, p.last_name, p.participant_id, r.kind AS person_kind, r.status, r.left_at
       FROM person_notes n
       JOIN registrations r ON r.id = n.registration_id
       JOIN people p ON p.id = r.person_id
       LEFT JOIN users u ON u.id = n.created_by
      WHERE n.event_id = ?
      ORDER BY n.created_at DESC
      LIMIT 5000`,
  )
    .bind(eventId)
    .all<NoteRow & { first_name: string; last_name: string; participant_id: string; person_kind: 'youth' | 'adult'; status: string; left_at: string | null }>();
  return c.json({
    notes: results.map((n) => ({
      ...noteJson(n),
      person: {
        name: `${n.first_name} ${n.last_name}`.trim(),
        participantId: n.participant_id,
        kind: n.person_kind,
        status: n.status,
        leftAt: n.left_at,
      },
    })),
  });
});

noteRoutes.post('/registrations/:registrationId/notes', async (c) => {
  const eventId = c.req.param('eventId')!;
  requirePermission(c, 'roster.edit', { eventId });
  const user = requireUser(c);
  const registrationId = uuid.safeParse(c.req.param('registrationId'));
  if (!registrationId.success) throw notFound();
  const input = await parseBody(c, z.strictObject({ kind: noteKind, body: bodyText, dueAt: when }));
  await editableEvent(c, eventId);
  const reg = await c.env.DB.prepare(`SELECT 1 FROM registrations WHERE id = ? AND event_id = ?`).bind(registrationId.data, eventId).first();
  if (!reg) throw notFound();
  const id = crypto.randomUUID();
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO person_notes (id, event_id, registration_id, kind, body, due_at, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      eventId,
      registrationId.data,
      input.kind,
      await seal(c.env, input.body),
      input.kind === 'pickup' && input.dueAt ? new Date(input.dueAt).toISOString() : null,
      user.userId,
      now,
      now,
    ),
    auditStatement(c.env.DB, {
      actor: { type: 'user', id: user.userId },
      action: 'note.create',
      eventId,
      targetType: 'registration',
      targetId: registrationId.data,
      detail: { kind: input.kind },
    }),
  ]);
  return c.json({ id }, 201);
});

/** Change the text or pickup time, or tick it off as sorted (or un-tick it). */
noteRoutes.patch('/notes/:noteId', async (c) => {
  const eventId = c.req.param('eventId')!;
  requirePermission(c, 'roster.edit', { eventId });
  const user = requireUser(c);
  const noteId = uuid.safeParse(c.req.param('noteId'));
  if (!noteId.success) throw notFound();
  const input = await parseBody(c, z.strictObject({ body: bodyText.optional(), dueAt: when, done: z.boolean().optional() }));
  await editableEvent(c, eventId);
  const note = await c.env.DB.prepare(`SELECT registration_id, kind, done_at FROM person_notes WHERE id = ? AND event_id = ?`)
    .bind(noteId.data, eventId)
    .first<{ registration_id: string; kind: string; done_at: string | null }>();
  if (!note) throw notFound();
  const now = nowIso();
  const cols: string[] = [];
  const binds: unknown[] = [];
  if (input.body !== undefined) {
    cols.push('body = ?');
    binds.push(await seal(c.env, input.body));
  }
  if (input.dueAt !== undefined && note.kind === 'pickup') {
    cols.push('due_at = ?');
    binds.push(input.dueAt ? new Date(input.dueAt).toISOString() : null);
  }
  if (input.done !== undefined) {
    cols.push('done_at = ?');
    binds.push(input.done ? (note.done_at ?? now) : null);
  }
  if (!cols.length) return c.json({ ok: true });
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE person_notes SET ${cols.join(', ')}, updated_at = ? WHERE id = ?`).bind(...binds, now, noteId.data),
    auditStatement(c.env.DB, {
      actor: { type: 'user', id: user.userId },
      action: 'note.update',
      eventId,
      targetType: 'registration',
      targetId: note.registration_id,
      detail: { noteId: noteId.data, ...(input.done !== undefined ? { done: input.done } : {}) },
    }),
  ]);
  return c.json({ ok: true });
});

noteRoutes.delete('/notes/:noteId', async (c) => {
  const eventId = c.req.param('eventId')!;
  requirePermission(c, 'roster.edit', { eventId });
  const user = requireUser(c);
  const noteId = uuid.safeParse(c.req.param('noteId'));
  if (!noteId.success) throw notFound();
  await editableEvent(c, eventId);
  const note = await c.env.DB.prepare(`SELECT registration_id FROM person_notes WHERE id = ? AND event_id = ?`).bind(noteId.data, eventId).first<{ registration_id: string }>();
  if (!note) throw notFound();
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM person_notes WHERE id = ? AND event_id = ?`).bind(noteId.data, eventId),
    auditStatement(c.env.DB, {
      actor: { type: 'user', id: user.userId },
      action: 'note.delete',
      eventId,
      targetType: 'registration',
      targetId: note.registration_id,
    }),
  ]);
  return c.json({ ok: true });
});
