import type { Env } from '../env';
import { normaliseShortCode } from '../../shared/credentials';
import { isSealed, participantKey, seal, shortCodeKey } from '../lib/vault';

/**
 * Encrypt participant data written before encryption existed (migration
 * 0036): names, participant IDs and typed lanyard codes, and fill in the
 * lookup hashes. Safe to run
 * any number of times: only values that aren't encrypted yet are touched.
 *
 * It must finish before anything new is written, or a person could be added
 * twice (once findable by hash, once not), so `ensureSealed` runs it before
 * the first request each Worker instance handles.
 */
export async function sealExisting(env: Env): Promise<{ people: number; cards: number }> {
  const raw = env.DB; // already-encrypted values may come back decrypted; re-sealing them is harmless
  const counts = { people: 0, cards: 0 };

  const people = await raw
    .prepare(
      `SELECT id, participant_id, participant_key, first_name, last_name FROM people WHERE participant_key IS NULL OR participant_id NOT LIKE 'enc1.%' OR first_name NOT LIKE 'enc1.%' OR (last_name <> '' AND last_name NOT LIKE 'enc1.%')`,
    )
    .all<{ id: string; participant_id: string; participant_key: string | null; first_name: string; last_name: string }>();
  const seenKeys = new Set<string>();
  const stmts: D1PreparedStatement[] = [];
  for (const p of people.results) {
    const id = isSealed(p.participant_id) ? null : p.participant_id;
    let key = p.participant_key;
    if (!key && id !== null) {
      key = await participantKey(env, id);
      // Two old IDs that only differ by case or leading zeros: keep the first findable.
      if (seenKeys.has(key)) key = null;
      else seenKeys.add(key);
    }
    stmts.push(
      raw
        .prepare(`UPDATE people SET participant_id = ?, participant_key = COALESCE(participant_key, ?), first_name = ?, last_name = ? WHERE id = ?`)
        .bind(
          id === null ? p.participant_id : await seal(env, id),
          key,
          isSealed(p.first_name) ? p.first_name : await seal(env, p.first_name),
          isSealed(p.last_name) || p.last_name === '' ? p.last_name : await seal(env, p.last_name),
          p.id,
        ),
    );
    counts.people++;
  }

  const cards = await raw
    .prepare(`SELECT id, status, short_code FROM credentials WHERE short_code_key IS NULL OR short_code NOT LIKE 'enc1.%'`)
    .all<{ id: string; status: string; short_code: string }>();
  for (const c of cards.results) {
    if (isSealed(c.short_code)) continue;
    // Retired codes carry a "~xxxxxxxx" suffix so a new card can reuse the number.
    const [code = '', suffix] = c.short_code.split('~');
    const key = await shortCodeKey(env, normaliseShortCode(code));
    stmts.push(
      raw
        .prepare(`UPDATE credentials SET short_code = ?, short_code_key = ? WHERE id = ?`)
        .bind(suffix ? `${await seal(env, code)}~${suffix}` : await seal(env, code), suffix ? `${key}~${suffix}` : key, c.id),
    );
    counts.cards++;
  }

  for (let i = 0; i < stmts.length; i += 90) await raw.batch(stmts.slice(i, i + 90));
  return counts;
}

// A plain flag, not a shared promise: Workers refuses to let one request wait on
// a promise another request created (handle_cross_request_promise_resolution),
// and a cached promise then fails every later request on this instance.
let sealed = false;

/** Run sealExisting once per Worker instance before anything else touches the data. */
export async function ensureSealed(env: Env): Promise<void> {
  if (sealed) return;
  // Requests that arrive together may each run it; it's safe to run any number of times.
  const r = await sealExisting(env);
  sealed = true;
  if (r.people + r.cards > 0) console.log(JSON.stringify({ level: 'info', event: 'sealed_existing', ...r }));
}
