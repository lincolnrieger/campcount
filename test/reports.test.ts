import { describe, expect, it } from 'vitest';
import { hashToken } from '../src/worker/services/credentials';
import { runMaintenance } from '../src/worker/services/maintenance';
import { csvCell } from '../src/worker/services/reports';
import { api, createEvent, createUser, grant, json, testEnv, addPeople } from './helpers';

const person = (participantId: string, o: Record<string, unknown> = {}) => ({
  participantId,
  firstName: `Kid${participantId}`,
  lastName: 'Example',
  kind: 'youth',
  ...o,
});

async function camp() {
  const admin = await createUser({ platformAdmin: true });
  const eventId = await createEvent(admin.id);
  await testEnv.DB.prepare(`UPDATE events SET feature_meals = 1, feature_site = 1 WHERE id = ?`).bind(eventId).run();
  const director = await createUser();
  await grant(director.id, 'event_manager', eventId);
  await addPeople(eventId, director.cookie, [person('1'), person('2', { firstName: '=HYPERLINK("http://evil")' }), person('3')]);
  await api(`/events/${eventId}/credentials/issue`, { cookie: director.cookie, body: { mode: 'missing' } });
  const { cards } = await json(await api(`/events/${eventId}/credentials/print`, { cookie: director.cookie, body: {} }));
  const kayak = await json(await api(`/events/${eventId}/activities`, { cookie: director.cookie, body: { name: 'Kayak', trackSignOut: true } }));
  const lunch = await json(await api(`/events/${eventId}/meals`, { cookie: director.cookie, body: { name: 'Lunch' } }));
  await api(`/events/${eventId}/transition`, { cookie: director.cookie, body: { to: 'open' } });
  const tokens: string[] = cards.map((c: any) => c.qr.split('#')[1]);
  return { admin, eventId, director, kayak: kayak.id as string, lunch: lunch.id as string, tokens };
}

let t = 0;
async function scans(eventId: string, cookie: string, items: { type: string; id: string | null; token: string; direction?: string }[]) {
  return json(
    await api(`/events/${eventId}/scans`, {
      cookie,
      body: {
        deviceId: 'report-device',
        scans: await Promise.all(
          items.map(async (i) => ({
            id: crypto.randomUUID(),
            contextType: i.type,
            contextId: i.id,
            direction: i.direction ?? 'in',
            deviceTime: new Date(Date.now() - 600_000 + t++ * 1000).toISOString(),
            method: 'qr',
            credentialHash: await hashToken(i.token),
          })),
        ),
      },
    }),
  );
}

describe('live dashboard', () => {
  it('counts from scan records without double counting repeats', async () => {
    const c = await camp();
    await scans(c.eventId, c.director.cookie, [
      { type: 'meal', id: c.lunch, token: c.tokens[0]! },
      { type: 'meal', id: c.lunch, token: c.tokens[0]! },
      { type: 'meal', id: c.lunch, token: c.tokens[1]! },
      { type: 'activity', id: c.kayak, token: c.tokens[0]! },
      { type: 'activity', id: c.kayak, token: c.tokens[1]! },
      { type: 'activity', id: c.kayak, token: c.tokens[1]!, direction: 'out' },
    ]);
    const live = await json(await api(`/events/${c.eventId}/live`, { cookie: c.director.cookie }));
    const lunch = live.contexts.find((x: any) => x.key === `meal:${c.lunch}`);
    expect(lunch).toMatchObject({ people: 2, expected: 3, duplicates: 1 });
    const kayak = live.contexts.find((x: any) => x.key === `activity:${c.kayak}`);
    expect(kayak).toMatchObject({ people: 2, presentNow: 1 });
    expect(live.roster).toMatchObject({ active: 3, youth: 3 });
  });

  it('is not available to volunteers', async () => {
    const c = await camp();
    const leader = await createUser();
    await grant(leader.id, 'scanner', c.eventId, c.kayak);
    expect((await api(`/events/${c.eventId}/live`, { cookie: leader.cookie })).status).toBe(403);
  });
});

describe('meal attendance', () => {
  it('lists who ate which meal, with role and weekend role, counting repeat scans once', async () => {
    const c = await camp();
    const dinner = (await json(await api(`/events/${c.eventId}/meals`, { cookie: c.director.cookie, body: { name: 'Dinner' } }))).id as string;
    await scans(c.eventId, c.director.cookie, [
      { type: 'meal', id: c.lunch, token: c.tokens[0]! },
      { type: 'meal', id: c.lunch, token: c.tokens[0]! },
      { type: 'meal', id: dinner, token: c.tokens[0]! },
      { type: 'meal', id: c.lunch, token: c.tokens[1]! },
    ]);
    const first = await json(await api(`/events/${c.eventId}/meal-attendance`, { cookie: c.director.cookie }));
    expect(first.meals.map((m: any) => [m.name, m.served])).toEqual([
      ['Lunch', 2],
      ['Dinner', 1],
    ]);
    const ateBoth = first.people.find((p: any) => p.ate.length === 2);
    expect(ateBoth.ate).toEqual([c.lunch, dinner]);
    expect(Object.keys(ateBoth.firstAt).sort()).toEqual([c.lunch, dinner].sort());
    expect(first.people.filter((p: any) => p.ate.length === 1).map((p: any) => p.ate)).toEqual([[c.lunch]]);
    const hungry = first.people.find((p: any) => p.ate.length === 0);

    await testEnv.DB.prepare(`UPDATE registrations SET kind = 'adult', weekend_role = 'Catering' WHERE id = ?`).bind(hungry.id).run();
    const res = await json(await api(`/events/${c.eventId}/meal-attendance?fresh`, { cookie: c.director.cookie }));
    expect(res.people.find((p: any) => p.id === hungry.id)).toMatchObject({ ate: [], kind: 'adult', weekendRole: 'Catering' });

    const csv = await (await api(`/events/${c.eventId}/exports/meal-attendance.csv`, { cookie: c.director.cookie })).text();
    expect(csv).toContain('"Name","Participant ID","Role","Weekend role","Left camp","Lunch","Dinner","Meals eaten","Meals missed"');
    expect(csv).toMatch(/,"Leader","Catering","","No","No","0","2"\r\n/);
  });

  it('is for people who can see reports', async () => {
    const c = await camp();
    const scanner = await createUser();
    await grant(scanner.id, 'scanner', c.eventId);
    expect((await api(`/events/${c.eventId}/meal-attendance`, { cookie: scanner.cookie })).status).toBe(403);
    const meal = await createUser();
    await grant(meal.id, 'meal_leader', c.eventId);
    expect((await api(`/events/${c.eventId}/exports/meal-attendance.csv`, { cookie: meal.cookie })).status).toBe(403);
  });
});

describe('left camp, not returning', () => {
  it('records their departure, stops expecting them at later meals, and can be undone', async () => {
    const c = await camp();
    const reg = (await json(await api(`/events/${c.eventId}/registrations`, { cookie: c.director.cookie }))).registrations[0];
    const card = await testEnv.DB.prepare(`SELECT token_hash FROM credentials WHERE registration_id = ? AND status = 'active'`).bind(reg.id).first<{ token_hash: string }>();
    const token = (await Promise.all(c.tokens.map(async (t) => [t, await hashToken(t)] as const))).find(([, h]) => h === card!.token_hash)![0];
    // On site and at kayaking; lunch was before they left, dinner after.
    await scans(c.eventId, c.director.cookie, [
      { type: 'site', id: null, token },
      { type: 'activity', id: c.kayak, token },
      { type: 'meal', id: c.lunch, token },
    ]);
    const now = Date.now();
    await testEnv.DB.prepare(`UPDATE meal_services SET starts_at = ? WHERE id = ?`).bind(new Date(now - 3600_000).toISOString(), c.lunch).run();
    const dinner = (await json(await api(`/events/${c.eventId}/meals`, { cookie: c.director.cookie, body: { name: 'Dinner' } }))).id as string;
    await testEnv.DB.prepare(`UPDATE meal_services SET starts_at = ? WHERE id = ?`).bind(new Date(now + 3600_000).toISOString(), dinner).run();

    const scanner = await createUser();
    await grant(scanner.id, 'scanner', c.eventId);
    expect((await api(`/events/${c.eventId}/registrations/${reg.id}/left`, { cookie: scanner.cookie, body: {} })).status).toBe(403);
    const future = await api(`/events/${c.eventId}/registrations/${reg.id}/left`, { cookie: c.director.cookie, body: { at: new Date(now + 3 * 3600_000).toISOString() } });
    expect(future.status).toBe(400);

    const res = await json(
      await api(`/events/${c.eventId}/registrations/${reg.id}/left`, { cookie: c.director.cookie, body: { at: new Date(now - 30 * 60_000).toISOString() } }),
    );
    expect(res.signedOut).toBe(2); // the gate and kayaking
    expect((await api(`/events/${c.eventId}/registrations/${reg.id}/left`, { cookie: c.director.cookie, body: {} })).status).toBe(409);

    const rec = await json(await api(`/events/${c.eventId}/reconciliation`, { cookie: c.director.cookie }));
    expect(rec.items.filter((i: any) => i.kind === 'still_present')).toEqual([]);
    const person = await json(await api(`/events/${c.eventId}/registrations/${reg.id}`, { cookie: c.director.cookie }));
    expect(person.registration.leftAt).toBe(res.leftAt);
    expect(person.where.site).toBe('off');

    const att = await json(await api(`/events/${c.eventId}/meal-attendance?fresh`, { cookie: c.director.cookie }));
    expect(att.people.find((p: any) => p.id === reg.id)).toMatchObject({ leftAt: res.leftAt, ate: [c.lunch], expected: [c.lunch] });
    const live = await json(await api(`/events/${c.eventId}/live?fresh`, { cookie: c.director.cookie }));
    expect(live.contexts.find((x: any) => x.key === `meal:${dinner}`).expected).toBe(2);
    expect(live.contexts.find((x: any) => x.key === `meal:${c.lunch}`).expected).toBe(3);

    const csv = await (await api(`/events/${c.eventId}/exports/meal-attendance.csv`, { cookie: c.director.cookie })).text();
    expect(csv).toMatch(/"Left camp","Lunch","Dinner","Meals eaten","Meals missed"/);
    expect(csv).toMatch(/,"Left camp","1","0"\r\n/);

    // A scan after leaving still counts, with a warning.
    const late = await scans(c.eventId, c.director.cookie, [{ type: 'meal', id: dinner, token }]);
    expect(JSON.stringify(late)).toContain('Marked as left camp, not returning.');

    expect((await api(`/events/${c.eventId}/registrations/${reg.id}/left`, { cookie: c.director.cookie, method: 'DELETE' })).status).toBe(200);
    const back = await json(await api(`/events/${c.eventId}/registrations/${reg.id}`, { cookie: c.director.cookie }));
    expect(back.registration.leftAt).toBeNull();
    const actions = await testEnv.DB.prepare(`SELECT action FROM audit_log WHERE event_id = ? AND target_id = ? AND action LIKE 'registration.%' AND action <> 'registration.add' ORDER BY id`).bind(c.eventId, reg.id).all<{ action: string }>();
    expect(actions.results.map((a) => a.action)).toEqual(['registration.left_camp', 'registration.returned']);
  });
});

describe('reconciliation and close-out', () => {
  it('lists people still signed in and lets a director sign them out with a reason', async () => {
    const c = await camp();
    await scans(c.eventId, c.director.cookie, [
      { type: 'activity', id: c.kayak, token: c.tokens[0]! },
      { type: 'site', id: null, token: c.tokens[2]! },
      { type: 'site', id: null, token: c.tokens[1]!, direction: 'out' },
    ]);
    const rec = await json(await api(`/events/${c.eventId}/reconciliation`, { cookie: c.director.cookie }));
    expect(rec.items.map((i: any) => i.kind).sort()).toEqual(['review', 'still_present', 'still_present']);

    const res = await json(
      await api(`/events/${c.eventId}/reconciliation/sign-out-all`, {
        cookie: c.director.cookie,
        body: { contextKey: `activity:${c.kayak}`, reason: 'Activity finished, all returned to camp' },
      }),
    );
    expect(res.signedOut).toBe(1);
    const after = await json(await api(`/events/${c.eventId}/reconciliation`, { cookie: c.director.cookie }));
    expect(after.items.filter((i: any) => i.contextKey === `activity:${c.kayak}`)).toEqual([]);
  });

  it('will not archive with open items unless explicitly acknowledged, and records that', async () => {
    const c = await camp();
    await scans(c.eventId, c.director.cookie, [{ type: 'site', id: null, token: c.tokens[0]! }]);
    await api(`/events/${c.eventId}/transition`, { cookie: c.director.cookie, body: { to: 'completed' } });
    const blocked = await api(`/events/${c.eventId}/transition`, { cookie: c.admin.cookie, body: { to: 'archived' } });
    expect(blocked.status).toBe(409);
    expect((await json(blocked)).error.message).toMatch(/1 attendance records/);
    const ok = await api(`/events/${c.eventId}/transition`, { cookie: c.admin.cookie, body: { to: 'archived', acknowledgeOpenItems: true } });
    expect(ok.status).toBe(200);
    const audit = await testEnv.DB.prepare(`SELECT detail FROM audit_log WHERE event_id = ? AND action = 'event.transition' ORDER BY id DESC LIMIT 1`)
      .bind(c.eventId)
      .first<{ detail: string }>();
    expect(JSON.parse(audit!.detail)).toMatchObject({ to: 'archived', openItemsAcknowledged: 1 });
  });
});

describe('exports', () => {
  it('applies permissions per export and audits downloads', async () => {
    const c = await camp();
    const manager = await createUser();
    await grant(manager.id, 'event_manager', c.eventId);
    const meal = await createUser();
    await grant(meal.id, 'meal_leader', c.eventId);
    const leader = await createUser();
    await grant(leader.id, 'scanner', c.eventId);

    expect((await api(`/events/${c.eventId}/exports/attendance.csv`, { cookie: manager.cookie })).status).toBe(200);
    expect((await api(`/events/${c.eventId}/exports/attendance.csv`, { cookie: meal.cookie })).status).toBe(403);
    expect((await api(`/events/${c.eventId}/exports/attendance.csv`, { cookie: leader.cookie })).status).toBe(403);
    expect((await api(`/events/${c.eventId}/exports/site.csv`, { cookie: manager.cookie })).status).toBe(200);

    const listed = await json(await api(`/events/${c.eventId}/exports`, { cookie: meal.cookie }));
    expect(listed.exports.map((e: any) => e.key)).toEqual([]);
    const audit = await testEnv.DB.prepare(`SELECT count(*) AS n FROM audit_log WHERE event_id = ? AND action = 'export.download'`).bind(c.eventId).first<{ n: number }>();
    expect(audit!.n).toBe(2); // only the manager's two successful downloads
  });

  it('scanners are kept out of the live dashboard and close-out', async () => {
    const c = await camp();
    const scanner = await createUser();
    await grant(scanner.id, 'scanner', c.eventId);
    expect((await api(`/events/${c.eventId}/reconciliation`, { cookie: scanner.cookie })).status).toBe(403);
  });

  it('has no dietary exports; CSVs state the time zone and neutralise formulas', async () => {
    const c = await camp();
    await scans(
      c.eventId,
      c.director.cookie,
      c.tokens.map((token) => ({ type: 'meal', id: c.lunch, token })),
    );
    for (const gone of ['catering', 'dietary-list']) expect((await api(`/events/${c.eventId}/exports/${gone}.csv`, { cookie: c.director.cookie })).status).toBe(404);

    const attendance = await (await api(`/events/${c.eventId}/exports/attendance.csv`, { cookie: c.director.cookie })).text();
    expect(attendance).toContain('All times are Australia/Adelaide');
    expect(attendance).not.toMatch(/"=HYPERLINK/);
    expect(attendance).toContain(`"'=HYPERLINK`);
  });

  it('csvCell escapes quotes and formula prefixes', () => {
    expect(csvCell('a"b')).toBe('"a""b"');
    for (const bad of ['=1+1', '+1', '-1', '@x']) expect(csvCell(bad).startsWith(`"'`)).toBe(true);
  });
});

describe('retention', () => {
  it('purges lanyards and the Side Quest after 90 days and named records after 2 years, keeping totals', async () => {
    const c = await camp();
    await scans(c.eventId, c.director.cookie, [{ type: 'meal', id: c.lunch, token: c.tokens[0]! }]);
    await api(`/events/${c.eventId}/transition`, { cookie: c.director.cookie, body: { to: 'completed' } });
    const closed = await testEnv.DB.prepare(`SELECT closed_at FROM events WHERE id = ?`).bind(c.eventId).first<{ closed_at: string }>();
    const at = (days: number) => new Date(Date.parse(closed!.closed_at) + days * 86400_000).toISOString();

    const regs = await testEnv.DB.prepare(`SELECT id FROM registrations WHERE event_id = ? LIMIT 2`).bind(c.eventId).all<{ id: string }>();
    await testEnv.DB.prepare(`INSERT INTO side_quest_collections (event_id, collector_id, collected_id, created_at) VALUES (?, ?, ?, ?)`)
      .bind(c.eventId, regs.results[0]!.id, regs.results[1]!.id, new Date().toISOString())
      .run();
    await runMaintenance(testEnv, at(89));
    expect((await testEnv.DB.prepare(`SELECT count(*) AS n FROM side_quest_collections WHERE event_id = ?`).bind(c.eventId).first<{ n: number }>())!.n).toBe(1);

    await runMaintenance(testEnv, at(91));
    const creds = await testEnv.DB.prepare(`SELECT DISTINCT status, token_ciphertext FROM credentials WHERE event_id = ?`).bind(c.eventId).all();
    expect(creds.results).toEqual([{ status: 'revoked', token_ciphertext: '' }]);
    const quest = await testEnv.DB.prepare(`SELECT count(*) AS n FROM side_quest_collections WHERE event_id = ?`).bind(c.eventId).first<{ n: number }>();
    expect(quest!.n).toBe(0);

    await runMaintenance(testEnv, at(731));
    const event = await testEnv.DB.prepare(`SELECT records_purged_at, archive_summary FROM events WHERE id = ?`)
      .bind(c.eventId)
      .first<{ records_purged_at: string; archive_summary: string }>();
    expect(event!.records_purged_at).not.toBeNull();
    const summary = JSON.parse(event!.archive_summary);
    expect(summary.contexts.find((x: any) => x.type === 'meal').people).toBe(1);
    for (const table of ['scans', 'registrations', 'credentials']) {
      const n = await testEnv.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE event_id = ?`).bind(c.eventId).first<{ n: number }>();
      expect(n!.n, table).toBe(0);
    }
    const actions = await testEnv.DB.prepare(`SELECT action FROM audit_log WHERE event_id = ? AND actor_type = 'system'`).bind(c.eventId).all<{ action: string }>();
    expect(actions.results.map((a) => a.action)).toEqual(['retention.purge_sensitive', 'retention.purge_records']);
  });
});
