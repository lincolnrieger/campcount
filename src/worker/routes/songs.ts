import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../context';
import { parseBody, requirePermission, requireUser } from '../context';
import { displayName } from '../../shared/names';
import type { AppContext } from '../context';
import { notFound } from '../lib/errors';
import { randomToken } from '../lib/crypto';
import { limitPublicNetwork } from '../lib/rateLimit';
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

/** Every request at a camp, oldest first. Full names for staff; the DJ gets first names and an initial. */
async function requestList(db: D1Database, eventId: string, fullNames: boolean) {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.title, s.artist, s.created_at, s.played_at, s.registration_id, r.kind, p.first_name, p.last_name
         FROM song_requests s JOIN registrations r ON r.id = s.registration_id JOIN people p ON p.id = r.person_id
        WHERE s.event_id = ? ORDER BY s.created_at LIMIT 5000`,
    )
    .bind(eventId)
    .all<SongRequestRow & { registration_id: string; kind: string; first_name: string; last_name: string }>();
  return results.map((r) => ({
    id: r.id,
    title: r.title,
    artist: r.artist,
    at: r.created_at,
    played: r.played_at !== null,
    name: fullNames ? `${r.first_name} ${r.last_name}`.trim() : displayName(r.first_name, r.last_name),
    kind: r.kind === 'adult' ? ('adult' as const) : ('youth' as const),
  }));
}

async function setPlayed(db: D1Database, eventId: string, id: string, played: boolean) {
  const res = await db.prepare(`UPDATE song_requests SET played_at = ? WHERE id = ? AND event_id = ?`).bind(played ? nowIso() : null, id, eventId).run();
  if (res.meta.changes !== 1) throw notFound();
}

songRoutes.get('/songs', async (c) => {
  const eventId = c.req.param('eventId')!;
  requirePermission(c, 'activities.manage', { eventId });
  const [ev, requests] = await Promise.all([
    c.env.DB.prepare(`SELECT song_requests_open, song_dj_code FROM events WHERE id = ?`).bind(eventId).first<{ song_requests_open: number; song_dj_code: string | null }>(),
    requestList(c.env.DB, eventId, true),
  ]);
  if (!ev) throw notFound();
  return c.json({ open: ev.song_requests_open === 1, djCode: ev.song_dj_code, requests });
});

/** Make the DJ link (a new one ends the old), or turn it off. */
songRoutes.post('/songs/dj-link', async (c) => {
  const eventId = c.req.param('eventId')!;
  requirePermission(c, 'activities.manage', { eventId });
  const user = requireUser(c);
  const { on } = await parseBody(c, z.strictObject({ on: z.boolean() }));
  const code = on ? randomToken(16) : null;
  const res = await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE events SET song_dj_code = ? WHERE id = ?`).bind(code, eventId),
    auditStatement(c.env.DB, { actor: { type: 'user', id: user.userId }, action: on ? 'songs.dj_link_new' : 'songs.dj_link_off', eventId, targetType: 'event', targetId: eventId }),
  ]);
  if (res[0]!.meta.changes !== 1) throw notFound();
  return c.json({ djCode: code });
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
  await setPlayed(c.env.DB, eventId, c.req.param('id'), played);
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

// ---------------------------------------------------------------- the DJ's link (no account)

/**
 * The DJ's page: anyone with the link sees the requests (first names and an
 * initial only) and can tick them off or take them off. Nothing else.
 */
export const publicSongRoutes = new Hono<AppEnv>();

async function eventByDjCode(c: AppContext, code: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(code)) throw notFound();
  await limitPublicNetwork(c, 'songs-dj');
  const e = await c.env.DB.prepare(`SELECT id, name, timezone, status, song_requests_open FROM events WHERE song_dj_code = ?`)
    .bind(code)
    .first<{ id: string; name: string; timezone: string; status: string; song_requests_open: number }>();
  // Once the camp is closed, the link stops working.
  if (!e || (e.status !== 'open' && e.status !== 'draft')) throw notFound();
  return e;
}

publicSongRoutes.get('/:code', async (c) => {
  const e = await eventByDjCode(c, c.req.param('code'));
  return c.json({ event: { name: e.name, timezone: e.timezone }, open: e.song_requests_open === 1, requests: await requestList(c.env.DB, e.id, false) });
});

publicSongRoutes.post('/:code/:id/played', async (c) => {
  const e = await eventByDjCode(c, c.req.param('code'));
  const { played } = await parseBody(c, z.strictObject({ played: z.boolean() }));
  await setPlayed(c.env.DB, e.id, c.req.param('id'), played);
  return c.json({ ok: true });
});

publicSongRoutes.delete('/:code/:id', async (c) => {
  const e = await eventByDjCode(c, c.req.param('code'));
  const id = c.req.param('id');
  const res = await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM song_requests WHERE id = ? AND event_id = ?`).bind(id, e.id),
    auditStatement(c.env.DB, { actor: { type: 'public' }, action: 'songs.remove_dj', eventId: e.id, targetType: 'song_request', targetId: id, onlyIfChanged: true }),
  ]);
  if (res[0]!.meta.changes !== 1) throw notFound();
  return c.json({ ok: true });
});
