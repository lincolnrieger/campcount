import { describe, expect, it } from 'vitest';
import { api, createEvent, createUser, grant, json, testEnv, addPeople } from './helpers';

async function camp() {
  const admin = await createUser({ platformAdmin: true });
  const eventId = await createEvent(admin.id);
  await testEnv.DB.prepare(`UPDATE events SET feature_self_signup = 1 WHERE id = ?`).bind(eventId).run();
  const manager = await createUser();
  await grant(manager.id, 'event_manager', eventId);
  const base = 700000 + Math.floor(Math.random() * 90000);
  await addPeople(eventId, manager.cookie, [
    { participantId: String(base + 1), firstName: 'Ava', lastName: 'Tune', kind: 'youth' },
    { participantId: String(base + 2), firstName: 'Dee', lastName: 'Tune', kind: 'adult' },
  ]);
  await api(`/events/${eventId}/credentials/issue`, { cookie: manager.cookie, body: { mode: 'missing' } });
  const { cards } = await json(await api(`/events/${eventId}/credentials/print`, { cookie: manager.cookie, body: {} }));
  const token = (first: string) => (cards as { name: string; qr: string }[]).find((x) => x.name.startsWith(first))!.qr.split('#')[1]!;
  return { eventId, manager, token };
}

const openPage = async (token: string) => json(await api('/public/signup/identify', { body: { token } }));
const setOpen = (eventId: string, cookie: string, open: boolean) => api(`/events/${eventId}/songs/settings`, { method: 'PUT', cookie, body: { open } });

describe('Song requests', () => {
  it('shows the Songs tab only while requests are on, and keeps the list when they are off', async () => {
    const c = await camp();
    // Off by default: no Songs tab, and requests are refused.
    const before = await openPage(c.token('Ava'));
    expect(before.songRequests).toBeNull();
    expect((await api('/public/signup/song', { body: { pass: before.pass, title: 'Wonderwall' } })).status).toBe(409);

    expect((await setOpen(c.eventId, c.manager.cookie, true)).status).toBe(200);
    const ava = await openPage(c.token('Ava'));
    expect(ava.songRequests).toEqual({ mine: [] });
    const after = await json(await api('/public/signup/song', { body: { pass: ava.pass, title: ' Wonderwall ', artist: 'Oasis' } }));
    expect(after.songRequests.mine).toMatchObject([{ title: 'Wonderwall', artist: 'Oasis', played: false }]);

    // Leaders can ask too.
    const dee = await openPage(c.token('Dee'));
    expect(dee.songRequests).toEqual({ mine: [] });
    await api('/public/signup/song', { body: { pass: dee.pass, title: 'Dancing Queen' } });

    expect((await setOpen(c.eventId, c.manager.cookie, false)).status).toBe(200);
    expect((await openPage(c.token('Ava'))).songRequests).toBeNull();
    expect((await api('/public/signup/song', { body: { pass: ava.pass, title: 'Another one' } })).status).toBe(409);

    // The managers' list stays.
    const list = await json(await api(`/events/${c.eventId}/songs`, { cookie: c.manager.cookie }));
    expect(list.open).toBe(false);
    expect(list.requests.map((r: { title: string; name: string }) => [r.title, r.name])).toEqual([
      ['Wonderwall', 'Ava Tune'],
      ['Dancing Queen', 'Dee Tune'],
    ]);
  });

  it('lets managers tick off and remove requests, and people take back their own', async () => {
    const c = await camp();
    await setOpen(c.eventId, c.manager.cookie, true);
    const ava = await openPage(c.token('Ava'));
    const one = await json(await api('/public/signup/song', { body: { pass: ava.pass, title: 'Song one' } }));
    const two = await json(await api('/public/signup/song', { body: { pass: one.pass, title: 'Song two' } }));
    const [second, first] = two.songRequests.mine as { id: string; title: string }[];
    expect(first!.title).toBe('Song one');

    expect((await api(`/events/${c.eventId}/songs/${first!.id}/played`, { cookie: c.manager.cookie, body: { played: true } })).status).toBe(200);
    // Played ones can't be taken back.
    const back = await json(await api('/public/signup/song/remove', { body: { pass: two.pass, id: first!.id } }));
    expect(back.songRequests.mine).toHaveLength(2);
    const gone = await json(await api('/public/signup/song/remove', { body: { pass: back.pass, id: second!.id } }));
    expect(gone.songRequests.mine).toMatchObject([{ title: 'Song one', played: true }]);

    expect((await api(`/events/${c.eventId}/songs/${first!.id}`, { method: 'DELETE', cookie: c.manager.cookie })).status).toBe(200);
    expect((await json(await api(`/events/${c.eventId}/songs`, { cookie: c.manager.cookie }))).requests).toEqual([]);
  });

  it('caps how many songs one person has waiting', async () => {
    const c = await camp();
    await setOpen(c.eventId, c.manager.cookie, true);
    let pass = (await openPage(c.token('Ava'))).pass as string;
    for (let i = 1; i <= 5; i++) pass = (await json(await api('/public/signup/song', { body: { pass, title: `Song ${i}` } }))).pass;
    expect((await api('/public/signup/song', { body: { pass, title: 'Song 6' } })).status).toBe(409);
  });

  it('is for event staff with activities.manage only', async () => {
    const c = await camp();
    const outsider = await createUser();
    expect((await api(`/events/${c.eventId}/songs`, { cookie: outsider.cookie })).status).toBe(404);
    const scanner = await createUser();
    await grant(scanner.id, 'scanner', c.eventId);
    expect((await api(`/events/${c.eventId}/songs`, { cookie: scanner.cookie })).status).toBe(403);
    expect((await setOpen(c.eventId, scanner.cookie, true)).status).toBe(403);
  });
});

describe('Song requests DJ link', () => {
  it('lets anyone with the link see, tick off and remove requests, until it is replaced or turned off', async () => {
    const c = await camp();
    await setOpen(c.eventId, c.manager.cookie, true);
    const ava = await openPage(c.token('Ava'));
    await api('/public/signup/song', { body: { pass: ava.pass, title: 'Wonderwall' } });

    const { djCode } = await json(await api(`/events/${c.eventId}/songs/dj-link`, { cookie: c.manager.cookie, body: { on: true } }));
    expect(djCode).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect((await json(await api(`/events/${c.eventId}/songs`, { cookie: c.manager.cookie }))).djCode).toBe(djCode);

    // No account: just the link. First name and an initial only.
    const view = await json(await api(`/public/songs/${djCode}`));
    expect(view.open).toBe(true);
    expect(view.requests).toMatchObject([{ title: 'Wonderwall', name: 'Ava T.', played: false }]);
    const id = view.requests[0].id;
    expect((await api(`/public/songs/${djCode}/${id}/played`, { body: { played: true } })).status).toBe(200);
    expect((await json(await api(`/public/songs/${djCode}`))).requests[0].played).toBe(true);
    expect((await api(`/public/songs/${djCode}/${id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await json(await api(`/public/songs/${djCode}`))).requests).toEqual([]);

    // A new link ends the old one; turning it off ends it too.
    const next = (await json(await api(`/events/${c.eventId}/songs/dj-link`, { cookie: c.manager.cookie, body: { on: true } }))).djCode;
    expect((await api(`/public/songs/${djCode}`)).status).toBe(404);
    expect((await api(`/public/songs/${next}`)).status).toBe(200);
    await api(`/events/${c.eventId}/songs/dj-link`, { cookie: c.manager.cookie, body: { on: false } });
    expect((await api(`/public/songs/${next}`)).status).toBe(404);
    expect((await api('/public/songs/not-a-real-code-at-all-xx')).status).toBe(404);
  });

  it('cannot touch another camp’s requests', async () => {
    const a = await camp();
    const b = await camp();
    await setOpen(b.eventId, b.manager.cookie, true);
    const bee = await openPage(b.token('Ava'));
    const id = (await json(await api('/public/signup/song', { body: { pass: bee.pass, title: 'Mine' } }))).songRequests.mine[0].id;
    const code = (await json(await api(`/events/${a.eventId}/songs/dj-link`, { cookie: a.manager.cookie, body: { on: true } }))).djCode;
    expect((await api(`/public/songs/${code}/${id}/played`, { body: { played: true } })).status).toBe(404);
    expect((await api(`/public/songs/${code}/${id}`, { method: 'DELETE' })).status).toBe(404);
  });
});
