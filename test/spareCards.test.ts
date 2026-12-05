import { describe, expect, it } from 'vitest';
import { addPeople, api, createEvent, createUser, grant, json } from './helpers';

async function camp() {
  const admin = await createUser({ platformAdmin: true });
  const eventId = await createEvent(admin.id, { status: 'open' });
  const manager = await createUser();
  await grant(manager.id, 'event_manager', eventId);
  await addPeople(eventId, manager.cookie, [
    { participantId: '100', firstName: 'Ava', lastName: 'Ng', kind: 'youth' },
    { participantId: '101', firstName: 'Ben', lastName: 'Ode', kind: 'youth' },
  ]);
  await api(`/events/${eventId}/credentials/issue`, { cookie: manager.cookie, body: { mode: 'missing' } });
  const people = (await json(await api(`/events/${eventId}/registrations`, { cookie: manager.cookie }))).registrations as { id: string; firstName: string }[];
  const reg = (first: string) => people.find((p) => p.firstName === first)!.id;
  const print = async () => (await json(await api(`/events/${eventId}/spare-cards/print`, { cookie: manager.cookie, body: {} }))).cards;
  const list = async () => (await json(await api(`/events/${eventId}/spare-cards`, { cookie: manager.cookie }))).cards;
  const tokenOf = (card: { qr: string }) => card.qr.split('#')[1]!;
  const identify = (token: string) => api('/public/signup/identify', { body: { token } });
  return { eventId, manager, reg, print, list, tokenOf, identify };
}

describe('spare cards', () => {
  it('prints blank, numbered cards that scan as nobody until linked', async () => {
    const c = await camp();
    expect((await api(`/events/${c.eventId}/spare-cards`, { cookie: c.manager.cookie, body: { count: 3, kind: 'youth' } })).status).toBe(201);
    expect((await api(`/events/${c.eventId}/spare-cards`, { cookie: c.manager.cookie, body: { count: 1, kind: 'adult' } })).status).toBe(201);

    const listed = await c.list();
    expect(listed.map((s: { number: number; kind: string }) => [s.number, s.kind])).toEqual([
      [1, 'youth'],
      [2, 'youth'],
      [3, 'youth'],
      [4, 'adult'],
    ]);
    // The list never carries live links.
    expect(JSON.stringify(listed)).not.toMatch(/"qr"|\/c#/);

    const cards = await c.print();
    expect(cards).toHaveLength(4);
    expect(cards[0]).toMatchObject({ name: '', kind: 'youth', person: null });
    expect(cards[0].shortCode).toMatch(/\w/);

    const res = await c.identify(c.tokenOf(cards[0]));
    expect(res.status).toBe(404);
    expect((await json(res)).error.code).toBe('spare_card');
  });

  it('links a spare to someone: it becomes their card, and their old one stops working', async () => {
    const c = await camp();
    await api(`/events/${c.eventId}/spare-cards`, { cookie: c.manager.cookie, body: { count: 2, kind: 'youth' } });
    const [spare] = await c.print();
    const { cards: before } = await json(await api(`/events/${c.eventId}/credentials/print`, { cookie: c.manager.cookie, body: {} }));
    const avaOld = before.find((x: { name: string }) => x.name.startsWith('Ava'));

    const link = await api(`/events/${c.eventId}/spare-cards/${spare.id}/link`, { cookie: c.manager.cookie, body: { registrationId: c.reg('Ava') } });
    expect(link.status).toBe(200);

    const view = await json(await c.identify(c.tokenOf(spare)));
    expect(view.person?.firstName ?? view.firstName ?? JSON.stringify(view)).toContain('Ava');
    expect((await c.identify(avaOld.qr.split('#')[1])).status).toBe(404);

    // The printed code works at the kiosk too.
    const { cards: after } = await json(await api(`/events/${c.eventId}/credentials/print`, { cookie: c.manager.cookie, body: {} }));
    expect(after.find((x: { name: string }) => x.name.startsWith('Ava')).shortCode).toBe(spare.shortCode);

    const listed = await c.list();
    expect(listed[0]).toMatchObject({ person: { registrationId: c.reg('Ava'), name: 'Ava Ng' }, working: true });
    // A linked card isn't printed again as a spare.
    expect((await c.print()).map((x: { id: string }) => x.id)).not.toContain(spare.id);
  });

  it('moves a card linked to the wrong person', async () => {
    const c = await camp();
    await api(`/events/${c.eventId}/spare-cards`, { cookie: c.manager.cookie, body: { count: 1, kind: 'youth' } });
    const [spare] = await c.print();
    await api(`/events/${c.eventId}/spare-cards/${spare.id}/link`, { cookie: c.manager.cookie, body: { registrationId: c.reg('Ava') } });
    expect((await api(`/events/${c.eventId}/spare-cards/${spare.id}/link`, { cookie: c.manager.cookie, body: { registrationId: c.reg('Ben') } })).status).toBe(200);

    expect((await c.list())[0]).toMatchObject({ person: { name: 'Ben Ode' }, working: true });
    const people = (await json(await api(`/events/${c.eventId}/registrations`, { cookie: c.manager.cookie }))).registrations;
    // Ava's old card was stopped when the spare went to her, so she has none now; Ben has the spare.
    expect(people.find((p: { firstName: string }) => p.firstName === 'Ava').shortCode).toBeNull();
    expect(people.find((p: { firstName: string }) => p.firstName === 'Ben').shortCode).toBe(spare.shortCode);
  });

  it('shows a linked card as no longer working once that lanyard is replaced', async () => {
    const c = await camp();
    await api(`/events/${c.eventId}/spare-cards`, { cookie: c.manager.cookie, body: { count: 1, kind: 'youth' } });
    const [spare] = await c.print();
    await api(`/events/${c.eventId}/spare-cards/${spare.id}/link`, { cookie: c.manager.cookie, body: { registrationId: c.reg('Ava') } });
    await api(`/events/${c.eventId}/credentials/issue`, { cookie: c.manager.cookie, body: { mode: 'replace', registrationIds: [c.reg('Ava')] } });
    expect((await c.list())[0].working).toBe(false);
    expect((await c.identify(c.tokenOf(spare))).status).toBe(404);
  });

  it('puts someone back on their own lanyard when it turns up, and the spare goes back in the pile', async () => {
    const c = await camp();
    await api(`/events/${c.eventId}/spare-cards`, { cookie: c.manager.cookie, body: { count: 1, kind: 'youth' } });
    const [spare] = await c.print();
    const { cards: before } = await json(await api(`/events/${c.eventId}/credentials/print`, { cookie: c.manager.cookie, body: {} }));
    const avaOld = before.find((x: { name: string }) => x.name.startsWith('Ava'));
    await api(`/events/${c.eventId}/spare-cards/${spare.id}/link`, { cookie: c.manager.cookie, body: { registrationId: c.reg('Ava') } });
    expect((await c.list())[0]).toMatchObject({ originalShortCode: avaOld.shortCode });

    const back = await api(`/events/${c.eventId}/spare-cards/${spare.id}/return`, { cookie: c.manager.cookie, body: {} });
    expect(back.status).toBe(200);
    expect((await json(back)).restored).toBe(true);

    // Her own card scans as her again, code and all; the spare is a blank spare again.
    expect((await c.identify(c.tokenOf(avaOld))).status).toBe(200);
    const spareView = await c.identify(c.tokenOf(spare));
    expect(spareView.status).toBe(404);
    expect((await json(spareView)).error.code).toBe('spare_card');
    const people = (await json(await api(`/events/${c.eventId}/registrations`, { cookie: c.manager.cookie }))).registrations;
    expect(people.find((p: { firstName: string }) => p.firstName === 'Ava').shortCode).toBe(avaOld.shortCode);
    expect((await c.list())[0]).toMatchObject({ linkedAt: null, person: null, working: true, originalShortCode: null });
    expect((await c.print()).map((x: { id: string }) => x.id)).toContain(spare.id);
    // Not linked any more, so there's nothing to give back.
    expect((await api(`/events/${c.eventId}/spare-cards/${spare.id}/return`, { cookie: c.manager.cookie, body: {} })).status).toBe(409);

    // The same spare can go to someone else, and Ava keeps her card.
    expect((await api(`/events/${c.eventId}/spare-cards/${spare.id}/link`, { cookie: c.manager.cookie, body: { registrationId: c.reg('Ben') } })).status).toBe(200);
    expect((await json(await c.identify(c.tokenOf(spare)))).person?.firstName ?? '').not.toBe('Ava');
    expect((await c.list())[0]).toMatchObject({ person: { name: 'Ben Ode' }, working: true });
    expect((await c.identify(c.tokenOf(avaOld))).status).toBe(200);
    const after = (await json(await api(`/events/${c.eventId}/registrations`, { cookie: c.manager.cookie }))).registrations;
    expect(after.find((p: { firstName: string }) => p.firstName === 'Ben').shortCode).toBe(spare.shortCode);
    expect(after.find((p: { firstName: string }) => p.firstName === 'Ava').shortCode).toBe(avaOld.shortCode);
  });

  it('won’t give back a spare that was replaced since', async () => {
    const c = await camp();
    await api(`/events/${c.eventId}/spare-cards`, { cookie: c.manager.cookie, body: { count: 1, kind: 'youth' } });
    const [spare] = await c.print();
    await api(`/events/${c.eventId}/spare-cards/${spare.id}/link`, { cookie: c.manager.cookie, body: { registrationId: c.reg('Ava') } });
    await api(`/events/${c.eventId}/credentials/issue`, { cookie: c.manager.cookie, body: { mode: 'replace', registrationIds: [c.reg('Ava')] } });
    expect((await api(`/events/${c.eventId}/spare-cards/${spare.id}/return`, { cookie: c.manager.cookie, body: {} })).status).toBe(409);
  });

  it('throws away unlinked spares only, and only the event team can manage them', async () => {
    const c = await camp();
    await api(`/events/${c.eventId}/spare-cards`, { cookie: c.manager.cookie, body: { count: 2, kind: 'youth' } });
    const [a, b] = await c.print();
    await api(`/events/${c.eventId}/spare-cards/${a.id}/link`, { cookie: c.manager.cookie, body: { registrationId: c.reg('Ava') } });
    expect((await api(`/events/${c.eventId}/spare-cards/${a.id}`, { cookie: c.manager.cookie, method: 'DELETE' })).status).toBe(409);
    expect((await api(`/events/${c.eventId}/spare-cards/${b.id}`, { cookie: c.manager.cookie, method: 'DELETE' })).status).toBe(200);
    expect(await c.list()).toHaveLength(1);
    expect((await c.identify(c.tokenOf(b))).status).toBe(404);

    const stranger = await createUser();
    // Someone outside the camp isn't told it exists.
    expect([403, 404]).toContain((await api(`/events/${c.eventId}/spare-cards`, { cookie: stranger.cookie })).status);
    expect([403, 404]).toContain((await api(`/events/${c.eventId}/spare-cards/print`, { cookie: stranger.cookie, body: {} })).status);
  });
});
