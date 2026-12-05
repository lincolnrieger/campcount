import { describe, expect, it } from 'vitest';
import { addPeople, api, createEvent, createUser, grant, json, testEnv } from './helpers';

async function camp() {
  const admin = await createUser({ platformAdmin: true });
  const eventId = await createEvent(admin.id, { status: 'open' });
  const manager = await createUser({ name: 'Mandy Manager' });
  await grant(manager.id, 'event_manager', eventId);
  await addPeople(eventId, manager.cookie, [
    { participantId: '200', firstName: 'Ava', lastName: 'Ng', kind: 'youth' },
    { participantId: '201', firstName: 'Ben', lastName: 'Ode', kind: 'youth' },
    { participantId: '202', firstName: 'Cal', lastName: 'Poe', kind: 'youth' },
  ]);
  const regs = async () => (await json(await api(`/events/${eventId}/registrations`, { cookie: manager.cookie }))).registrations as any[];
  const people = await regs();
  const reg = (first: string) => people.find((p) => p.firstName === first)!.id as string;
  return { eventId, manager, reg, regs };
}

describe('person notes', () => {
  it('adds notes and early pickups to a person, shown on their page, in People and in Reports', async () => {
    const c = await camp();
    const ava = c.reg('Ava');
    const due = '2026-12-06T05:30:00.000Z';
    expect((await api(`/events/${c.eventId}/registrations/${ava}/notes`, { cookie: c.manager.cookie, body: { kind: 'note', body: 'Borrowed a hat' } })).status).toBe(201);
    expect(
      (await api(`/events/${c.eventId}/registrations/${ava}/notes`, { cookie: c.manager.cookie, body: { kind: 'pickup', body: 'Mum (Sarah) collecting', dueAt: due } })).status,
    ).toBe(201);

    const page = await json(await api(`/events/${c.eventId}/registrations/${ava}`, { cookie: c.manager.cookie }));
    expect(page.notes.map((n: any) => [n.kind, n.body, n.dueAt, n.by])).toEqual([
      ['pickup', 'Mum (Sarah) collecting', due, 'Mandy Manager'],
      ['note', 'Borrowed a hat', null, 'Mandy Manager'],
    ]);
    // The text is stored encrypted.
    const raw = await testEnv.DB.prepare(`SELECT body FROM person_notes WHERE registration_id = ?`).bind(ava).all<{ body: string }>();
    expect(raw.results.every((r) => r.body.startsWith('enc1.'))).toBe(true);

    expect((await c.regs()).find((p) => p.id === ava)).toMatchObject({ openNotes: 2, openPickups: 1 });

    const { notes } = await json(await api(`/events/${c.eventId}/notes`, { cookie: c.manager.cookie }));
    expect(notes).toHaveLength(2);
    expect(notes[0].person).toMatchObject({ name: 'Ava Ng', participantId: '200' });

    // Tick the hat off: it's sorted, and no longer counts as open.
    const hat = page.notes.find((n: any) => n.kind === 'note');
    expect((await api(`/events/${c.eventId}/notes/${hat.id}`, { cookie: c.manager.cookie, method: 'PATCH', body: { done: true } })).status).toBe(200);
    expect((await c.regs()).find((p) => p.id === ava)).toMatchObject({ openNotes: 1, openPickups: 1 });
    expect((await api(`/events/${c.eventId}/notes/${hat.id}`, { cookie: c.manager.cookie, method: 'PATCH', body: { body: 'Borrowed a blue hat' } })).status).toBe(200);

    const csv = await (await api(`/events/${c.eventId}/exports/notes.csv`, { cookie: c.manager.cookie })).text();
    expect(csv).toContain('Borrowed a blue hat');
    expect(csv).toContain('Early pickup');

    expect((await api(`/events/${c.eventId}/notes/${hat.id}`, { cookie: c.manager.cookie, method: 'DELETE' })).status).toBe(200);
    expect((await json(await api(`/events/${c.eventId}/notes`, { cookie: c.manager.cookie }))).notes).toHaveLength(1);
  });

  it('keeps notes to the event team', async () => {
    const c = await camp();
    const stranger = await createUser();
    expect([403, 404]).toContain((await api(`/events/${c.eventId}/notes`, { cookie: stranger.cookie })).status);
    expect([403, 404]).toContain(
      (await api(`/events/${c.eventId}/registrations/${c.reg('Ava')}/notes`, { cookie: stranger.cookie, body: { kind: 'note', body: 'x' } })).status,
    );
    expect((await api(`/events/${c.eventId}/registrations/${c.reg('Ava')}/notes`, { cookie: c.manager.cookie, body: { kind: 'note', body: '  ' } })).status).toBe(400);
  });

  it('lists who left camp and who was withdrawn, with when', async () => {
    const c = await camp();
    await api(`/events/${c.eventId}/registrations/${c.reg('Ava')}/left`, { cookie: c.manager.cookie, body: {} });
    await api(`/events/${c.eventId}/registrations/${c.reg('Ava')}/notes`, { cookie: c.manager.cookie, body: { kind: 'pickup', body: 'Dad collecting' } });
    await api(`/events/${c.eventId}/registrations/${c.reg('Ben')}`, { cookie: c.manager.cookie, method: 'PATCH', body: { status: 'withdrawn' } });

    const people = await c.regs();
    expect(people.find((p) => p.firstName === 'Ben').withdrawnAt).toMatch(/^\d{4}-/);
    expect(people.find((p) => p.firstName === 'Cal').withdrawnAt).toBeNull();

    const csv = await (await api(`/events/${c.eventId}/exports/left-withdrawn.csv`, { cookie: c.manager.cookie })).text();
    expect(csv).toMatch(/Ava Ng.*Left camp, not returning.*Dad collecting/);
    expect(csv).toMatch(/Ben Ode.*Withdrawn/);
    expect(csv).not.toContain('Cal Poe');

    // Restoring clears when they were withdrawn.
    await api(`/events/${c.eventId}/registrations/${c.reg('Ben')}`, { cookie: c.manager.cookie, method: 'PATCH', body: { status: 'active' } });
    expect((await c.regs()).find((p) => p.firstName === 'Ben').withdrawnAt).toBeNull();
  });
});
