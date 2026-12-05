import { Hono } from 'hono';
import { z } from 'zod';
import { credentialUrl, formatShortCode } from '../../shared/credentials';
import { isEditable } from '../../shared/lifecycle';
import { roleSchema } from '../../shared/schemas';
import { roleStyle } from '../../shared/roles';
import type { AppContext, AppEnv } from '../context';
import { parseBody, requirePermission, requireUser } from '../context';
import { conflict, notFound } from '../lib/errors';
import { randomToken } from '../lib/crypto';
import { nowIso } from '../lib/time';
import { seal, shortCodeKey } from '../lib/vault';
import { auditStatement } from '../services/audit';
import { decryptToken, encryptToken, hashToken, randomShortCode } from '../services/credentials';
import { getEventRow } from './events';

/**
 * Spare cards: lanyards printed with no one on them, kept for people who
 * register on the day or turn up without their lanyard. Until one is linked
 * to someone it isn't a credential, so nothing recognises it. Linking makes
 * it that person's card (their previous card stops working).
 */
export const spareCardRoutes = new Hono<AppEnv>();

const MAX_SPARES = 500;
const uuid = z.uuid();

async function editableEvent(c: AppContext, eventId: string) {
  const event = await getEventRow(c.env.DB, eventId);
  if (!event) throw notFound();
  if (!isEditable(event.status)) throw conflict('This event is closed. Reopen it to change lanyards.');
  return event;
}

interface SpareRow {
  id: string;
  number: number;
  kind: 'youth' | 'adult';
  short_code: string;
  token_ciphertext: string;
  created_at: string;
  printed_at: string | null;
  linked_at: string | null;
  credential_id: string | null;
  credential_status: string | null;
  registration_id: string | null;
  first_name: string | null;
  last_name: string | null;
  /** The lanyard this card replaced (its code, with the '~' retirement suffix), if it had one. */
  original_code: string | null;
}

async function spareRows(c: AppContext, eventId: string): Promise<SpareRow[]> {
  const { results } = await c.env.DB.prepare(
    `SELECT s.id, s.number, s.kind, s.short_code, s.token_ciphertext, s.created_at, s.printed_at, s.linked_at, s.credential_id,
            cr.status AS credential_status, r.id AS registration_id, p.first_name, p.last_name,
            (SELECT o.short_code FROM credentials o
              WHERE s.linked_at IS NOT NULL AND o.registration_id = cr.registration_id AND o.id <> s.credential_id
                AND o.status = 'revoked' AND o.revoked_at = s.linked_at
              LIMIT 1) AS original_code
       FROM spare_cards s
       LEFT JOIN credentials cr ON cr.id = s.credential_id
       LEFT JOIN registrations r ON r.id = cr.registration_id
       LEFT JOIN people p ON p.id = r.person_id
      WHERE s.event_id = ?
      ORDER BY s.number`,
  )
    .bind(eventId)
    .all<SpareRow>();
  return results;
}

const summary = (s: SpareRow) => ({
  id: s.id,
  number: s.number,
  kind: s.kind,
  style: roleStyle(s.kind),
  shortCode: formatShortCode(s.short_code),
  createdAt: s.created_at,
  printedAt: s.printed_at,
  linkedAt: s.linked_at,
  /** Who it's linked to, if anyone. */
  person: s.linked_at && s.registration_id ? { registrationId: s.registration_id, name: `${s.first_name ?? ''} ${s.last_name ?? ''}`.trim() } : null,
  /** False once linked and then replaced (or the person was removed): the card no longer scans. */
  working: !s.linked_at || s.credential_status === 'active',
  /** The lanyard it replaced, which "Back to their own lanyard" turns on again. */
  originalShortCode: s.linked_at && s.original_code ? formatShortCode(s.original_code.split('~')[0]!) : null,
});

/** The camp's spare cards, without their live links. */
spareCardRoutes.get('/spare-cards', async (c) => {
  const eventId = c.req.param('eventId')!;
  requirePermission(c, 'credentials.manage', { eventId });
  return c.json({ cards: (await spareRows(c, eventId)).map(summary) });
});

/** Make more spare cards, numbered on from the last. */
spareCardRoutes.post('/spare-cards', async (c) => {
  const eventId = c.req.param('eventId')!;
  requirePermission(c, 'credentials.manage', { eventId });
  const user = requireUser(c);
  const { count, kind } = await parseBody(c, z.strictObject({ count: z.number().int().min(1).max(200), kind: roleSchema }));
  await editableEvent(c, eventId);
  const now = nowIso();
  for (let attempt = 0; ; attempt++) {
    const have = await c.env.DB.prepare(`SELECT COUNT(*) AS n, COALESCE(MAX(number), 0) AS top FROM spare_cards WHERE event_id = ?`)
      .bind(eventId)
      .first<{ n: number; top: number }>();
    if ((have?.n ?? 0) + count > MAX_SPARES) throw conflict(`A camp can have up to ${MAX_SPARES} spare cards.`);
    const made = await Promise.all(
      Array.from({ length: count }, async () => {
        const token = randomToken(16);
        const code = randomShortCode();
        return { token, code, key: await shortCodeKey(c.env, code) };
      }),
    );
    // A code already on someone's lanyard (vanishingly rare): make a fresh set.
    const taken = await c.env.DB.prepare(`SELECT 1 FROM credentials WHERE event_id = ? AND short_code_key IN (SELECT value FROM json_each(?)) LIMIT 1`)
      .bind(eventId, JSON.stringify(made.map((m) => m.key)))
      .first();
    if (taken && attempt < 3) continue;
    const statements = await Promise.all(
      made.map(async (m, i) =>
        c.env.DB.prepare(
          `INSERT INTO spare_cards (id, event_id, number, kind, token_hash, token_ciphertext, short_code, short_code_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(crypto.randomUUID(), eventId, (have?.top ?? 0) + i + 1, kind, await hashToken(m.token), await encryptToken(c.env, m.token), await seal(c.env, m.code), m.key, now),
      ),
    );
    try {
      // One batch is one transaction: all made, or none.
      await c.env.DB.batch(statements);
      break;
    } catch (err) {
      // Someone else made spares at the same moment (same numbers), or a code clash: try again.
      if (attempt < 3 && String(err).includes('UNIQUE')) continue;
      throw err;
    }
  }
  await auditStatement(c.env.DB, { actor: { type: 'user', id: user.userId }, action: 'spare_cards.create', eventId, detail: { count, kind } }).run();
  return c.json({ created: count }, 201);
});

/** Spare cards with their live links, for printing. Restricted and audited like printing lanyards. */
spareCardRoutes.post('/spare-cards/print', async (c) => {
  const eventId = c.req.param('eventId')!;
  requirePermission(c, 'credentials.manage', { eventId });
  const user = requireUser(c);
  const { ids } = await parseBody(c, z.strictObject({ ids: z.array(uuid).max(MAX_SPARES).optional() }));
  const wanted = ids ? new Set(ids) : null;
  const origin = new URL(c.req.url).origin;
  const rows = (await spareRows(c, eventId)).filter((s) => (!wanted || wanted.has(s.id)) && !s.linked_at);
  const cards = await Promise.all(
    rows.map(async (s) => ({
      ...summary(s),
      // Blank, to write a name on by hand.
      name: '',
      firstName: '',
      lastName: '',
      qr: credentialUrl(origin, await decryptToken(c.env, s.token_ciphertext)),
    })),
  );
  await auditStatement(c.env.DB, { actor: { type: 'user', id: user.userId }, action: 'spare_cards.print', eventId, detail: { count: cards.length } }).run();
  return c.json({ cards });
});

/** Mark spare cards as printed (after their PDF is downloaded). */
spareCardRoutes.post('/spare-cards/printed', async (c) => {
  const eventId = c.req.param('eventId')!;
  requirePermission(c, 'credentials.manage', { eventId });
  const { ids, printed } = await parseBody(c, z.strictObject({ ids: z.array(uuid).min(1).max(MAX_SPARES), printed: z.boolean() }));
  const at = printed ? nowIso() : null;
  await c.env.DB.prepare(`UPDATE spare_cards SET printed_at = ? WHERE event_id = ? AND id IN (SELECT value FROM json_each(?))`)
    .bind(at, eventId, JSON.stringify(ids))
    .run();
  return c.json({ ok: true, printedAt: at });
});

/**
 * Link a spare card to someone on the camp: it becomes their card, and the
 * card they had stops working. A card already linked moves to this person
 * (to fix a mistake); the person it was on is left without a card.
 */
spareCardRoutes.post('/spare-cards/:spareId/link', async (c) => {
  const eventId = c.req.param('eventId')!;
  requirePermission(c, 'credentials.manage', { eventId });
  const user = requireUser(c);
  const spareId = uuid.safeParse(c.req.param('spareId'));
  if (!spareId.success) throw notFound();
  const { registrationId } = await parseBody(c, z.strictObject({ registrationId: uuid }));
  await editableEvent(c, eventId);

  const spare = await c.env.DB.prepare(
    `SELECT id, token_hash, token_ciphertext, short_code, short_code_key, printed_at, credential_id FROM spare_cards WHERE id = ? AND event_id = ?`,
  )
    .bind(spareId.data, eventId)
    .first<{ id: string; token_hash: string; token_ciphertext: string; short_code: string; short_code_key: string; printed_at: string | null; credential_id: string | null }>();
  if (!spare) throw notFound();
  const person = await c.env.DB.prepare(`SELECT id FROM registrations WHERE id = ? AND event_id = ? AND status = 'active'`).bind(registrationId, eventId).first();
  if (!person) throw notFound();

  const now = nowIso();
  // The DB layer opens sealed values on read: seal the code again for writing.
  const sealedCode = await seal(c.env, spare.short_code);
  const credentialId = spare.credential_id ?? crypto.randomUUID();
  await c.env.DB.batch([
    // Their current card (if any, and if it isn't this one) stops working, its typed code retired.
    c.env.DB.prepare(
      `UPDATE credentials SET status = 'revoked', revoked_at = ?,
          short_code = short_code || '~' || substr(id, 1, 8), short_code_key = short_code_key || '~' || substr(id, 1, 8)
        WHERE registration_id = ? AND status = 'active' AND id <> ?`,
    ).bind(now, registrationId, credentialId),
    spare.credential_id
      ? // Already linked: the card moves to this person, working again if it had been replaced.
        c.env.DB.prepare(
          `UPDATE credentials SET registration_id = ?, status = 'active', revoked_at = NULL, short_code = ?, short_code_key = ? WHERE id = ? AND event_id = ?`,
        ).bind(registrationId, sealedCode, spare.short_code_key, credentialId, eventId)
      : c.env.DB.prepare(
          `INSERT INTO credentials (id, event_id, registration_id, token_hash, token_ciphertext, short_code, short_code_key, issued_at, printed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(credentialId, eventId, registrationId, spare.token_hash, spare.token_ciphertext, sealedCode, spare.short_code_key, now, spare.printed_at ?? now),
    c.env.DB.prepare(`UPDATE spare_cards SET credential_id = ?, linked_at = ? WHERE id = ?`).bind(credentialId, now, spare.id),
    auditStatement(c.env.DB, {
      actor: { type: 'user', id: user.userId },
      action: 'spare_cards.link',
      eventId,
      targetType: 'registration',
      targetId: registrationId,
      detail: { spareCardId: spare.id, moved: !!spare.credential_id },
    }),
  ]);
  return c.json({ ok: true });
});

/**
 * Their own lanyard turned up: it works again, and this spare goes back in the
 * pile to give to someone else. The spare stops scanning as them straight away.
 * If the spare didn't replace a lanyard (they were new), it's just unlinked.
 */
spareCardRoutes.post('/spare-cards/:spareId/return', async (c) => {
  const eventId = c.req.param('eventId')!;
  requirePermission(c, 'credentials.manage', { eventId });
  const user = requireUser(c);
  const spareId = uuid.safeParse(c.req.param('spareId'));
  if (!spareId.success) throw notFound();
  await editableEvent(c, eventId);

  const spare = (await spareRows(c, eventId)).find((s) => s.id === spareId.data);
  if (!spare) throw notFound();
  if (!spare.linked_at || !spare.credential_id) throw conflict('This spare card isn’t linked to anyone.');
  if (spare.credential_status !== 'active')
    throw conflict('This spare card no longer works for them (their lanyard was replaced since). Throwing it back isn’t possible; issue them a lanyard from the Print tab.');

  // The card the spare replaced: stopped at the very moment the spare was linked.
  const original = await c.env.DB.prepare(
    `SELECT id, short_code, short_code_key FROM credentials
      WHERE registration_id = ? AND event_id = ? AND id <> ? AND status = 'revoked' AND revoked_at = ?
      ORDER BY issued_at DESC LIMIT 1`,
  )
    .bind(spare.registration_id, eventId, spare.credential_id, spare.linked_at)
    .first<{ id: string; short_code: string; short_code_key: string }>();

  const now = nowIso();
  const statements = [
    // The spare stops scanning as them, its typed code retired (it's put back when the spare is linked again).
    c.env.DB.prepare(
      `UPDATE credentials SET status = 'revoked', revoked_at = ?,
          short_code = short_code || '~' || substr(id, 1, 8), short_code_key = short_code_key || '~' || substr(id, 1, 8)
        WHERE id = ? AND status = 'active'`,
    ).bind(now, spare.credential_id),
  ];
  if (original) {
    // Their own lanyard works again, with its typed code back.
    statements.push(
      c.env.DB.prepare(`UPDATE credentials SET status = 'active', revoked_at = NULL, short_code = ?, short_code_key = ? WHERE id = ?`).bind(
        await seal(c.env, original.short_code.split('~')[0]!),
        original.short_code_key.split('~')[0]!,
        original.id,
      ),
    );
  }
  statements.push(
    // Back in the pile. credential_id is kept: linking it again reuses that card for the next person.
    c.env.DB.prepare(`UPDATE spare_cards SET linked_at = NULL WHERE id = ?`).bind(spare.id),
    auditStatement(c.env.DB, {
      actor: { type: 'user', id: user.userId },
      action: 'spare_cards.return',
      eventId,
      targetType: 'registration',
      targetId: spare.registration_id!,
      detail: { spareCardId: spare.id, restoredCredentialId: original?.id ?? null },
    }),
  );
  try {
    await c.env.DB.batch(statements);
  } catch (err) {
    if (String(err).includes('UNIQUE')) throw conflict('Their own lanyard’s code is now on someone else’s card, so it can’t be turned back on. Issue them a new lanyard instead.');
    throw err;
  }
  return c.json({ ok: true, restored: !!original });
});

/** Throw away a spare card that was never linked (lost, or not needed): it can never be used. */
spareCardRoutes.delete('/spare-cards/:spareId', async (c) => {
  const eventId = c.req.param('eventId')!;
  requirePermission(c, 'credentials.manage', { eventId });
  const user = requireUser(c);
  const spareId = uuid.safeParse(c.req.param('spareId'));
  if (!spareId.success) throw notFound();
  const row = await c.env.DB.prepare(`SELECT linked_at FROM spare_cards WHERE id = ? AND event_id = ?`).bind(spareId.data, eventId).first<{ linked_at: string | null }>();
  if (!row) throw notFound();
  if (row.linked_at) throw conflict('This card is linked to someone. Replace their lanyard from their page instead.');
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM spare_cards WHERE id = ? AND event_id = ? AND linked_at IS NULL`).bind(spareId.data, eventId),
    auditStatement(c.env.DB, { actor: { type: 'user', id: user.userId }, action: 'spare_cards.delete', eventId, targetType: 'spare_card', targetId: spareId.data }),
  ]);
  return c.json({ ok: true });
});
