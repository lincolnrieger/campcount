import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../context';
import { parseBody, requirePermission, requireUser } from '../context';
import { notFound } from '../lib/errors';
import { nowIso } from '../lib/time';
import { auditStatement } from '../services/audit';

/**
 * Song requests (staff side). People ask for songs from their own camp page
 * while the camp is taking requests. Switching requests off hides the Songs
 * tab on everyone's page; the list here always stays.
 */
export const songRoutes = new Hono<AppEnv>();

export interface SongRequestRow {
  id: string;
  title: string;
  artist: string;
  created_at: string;
  played_at: string | null;
}

/** Whether a camp is taking song requests right now. */
export async function songRequestsOpen(db: D1Database, eventId: string): Promise<boolean> {
  const row = await db.prepare(`SELECT song_requests_open FROM events WHERE id = ?`).bind(eventId).first<{ song_requests_open: number }>();
  return row?.song_requests_open === 1;
}

/** One person's own requests, newest first. */
export async function songRequestsBy(db: D1Database, registrationId: string) {
  const { results } = await db
    .prepare(`SELECT id, title, artist, created_at, played_at FROM song_requests WHERE registration_id = ? ORDER BY created_at DESC LIMIT 50`)
    .bind(registrationId)
    .all<SongRequestRow>();
  return results.map((r) => ({ id: r.id, title: r.title, artist: r.artist, at: r.created_at, played: r.played_at !== null }));
}

songRoutes.get('/songs', async (c) => {
  const eventId = c.req.param('eventId')!;
  requirePermission(c, 'activities.manage', { eventId });
  const [open, list] = await Promise.all([
    songRequestsOpen(c.env.DB, eventId),
    c.env.DB.prepare(
      `SELECT s.id, s.title, s.artist, s.created_at, s.played_at, s.registration_id, r.kind, p.first_name, p.last_name
         FROM song_requests s JOIN registrations r ON r.id = s.registration_id JOIN people p ON p.id = r.person_id
        WHERE s.event_id = ? ORDER BY s.created_at LIMIT 5000`,
    )
      .bind(eventId)
      .all<SongRequestRow & { registration_id: string; kind: string; first_name: string; last_name: string }>(),
  ]);
  return c.json({
    open,
    requests: list.results.map((r) => ({
      id: r.id,
      title: r.title,
      artist: r.artist,
      at: r.created_at,
      played: r.played_at !== null,
      registrationId: r.registration_id,
      name: `${r.first_name} ${r.last_name}`.trim(),
      kind: r.kind === 'adult' ? 'adult' : 'youth',
    })),
  });
});

/** Start or stop taking requests. The list is kept either way. */
songRoutes.put('/songs/settings', async (c) => {
  const eventId = c.req.param('eventId')!;
  requirePermission(c, 'activities.manage', { eventId });
  const user = requireUser(c);
  const { open } = await parseBody(c, z.strictObject({ open: z.boolean() }));
  const res = await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE events SET song_requests_open = ? WHERE id = ?`).bind(open ? 1 : 0, eventId),
    auditStatement(c.env.DB, { actor: { type: 'user', id: user.userId }, action: open ? 'songs.open' : 'songs.close', eventId, targetType: 'event', targetId: eventId, onlyIfChanged: true }),
  ]);
  if (res[0]!.meta.changes !== 1) throw notFound();
  return c.json({ open });
});

/** Tick a request off as played (or not). */
songRoutes.post('/songs/:id/played', async (c) => {
  const eventId = c.req.param('eventId')!;
  requirePermission(c, 'activities.manage', { eventId });
  const { played } = await parseBody(c, z.strictObject({ played: z.boolean() }));
  const res = await c.env.DB.prepare(`UPDATE song_requests SET played_at = ? WHERE id = ? AND event_id = ?`)
    .bind(played ? nowIso() : null, c.req.param('id'), eventId)
    .run();
  if (res.meta.changes !== 1) throw notFound();
  return c.json({ ok: true });
});

/** Take a request off the list (a joke, a repeat, something not for camp). */
songRoutes.delete('/songs/:id', async (c) => {
  const eventId = c.req.param('eventId')!;
  requirePermission(c, 'activities.manage', { eventId });
  const user = requireUser(c);
  const id = c.req.param('id');
  const res = await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM song_requests WHERE id = ? AND event_id = ?`).bind(id, eventId),
    auditStatement(c.env.DB, { actor: { type: 'user', id: user.userId }, action: 'songs.remove', eventId, targetType: 'song_request', targetId: id, onlyIfChanged: true }),
  ]);
  if (res[0]!.meta.changes !== 1) throw notFound();
  return c.json({ ok: true });
});
