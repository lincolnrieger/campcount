import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { ROLE_LABEL, roleStyle } from '../../shared/roles';
import { clockInZone, dayInZone, dayLabel, eventDays, timeInZone, timeRange, todayInZone, zonedIso } from '../../shared/time';
import { ApiFailure, api } from '../api';
import type { CardPerson } from '../../shared/lanyardDesign';
import type { Where } from '../model';
import { scanVerb } from '../model';
import { recordByHand } from '../scan/manual';
import { useApi } from '../useApi';
import { Badge, Banner, Button, ButtonLink, Choice, Field, Icon, LoadError, Loading, Menu, PageHeader, Section, Sheet, SkeletonHeader, SkeletonRows, useConfirm, useToast } from '../ui';
import type { MenuItem, Tone } from '../ui';
import { useEvent } from './EventLayout';
import { NOTE_KIND, NoteBadges, NoteForm, whenLabel } from '../components/Notes';
import type { Note, NoteInput } from '../components/Notes';

interface PersonData {
  registration: {
    id: string;
    participantId: string;
    firstName: string;
    lastName: string;
    displayName: string;
    kind: 'youth' | 'adult';
    status: 'active' | 'withdrawn';
    /** Their role for the whole camp, like Catering. Empty for none. */
    weekendRole: string;
    /** When they left camp for good; null if they haven't. */
    leftAt: string | null;
    shortCode: string | null;
  };
  /** Notes leaders have added: early pickups first, then newest first. */
  notes: Note[];
  /** Weekend roles already in use at this camp, to suggest. */
  weekendRoles: string[];
  /** Leader roster duties they're on, soonest first. */
  duties: { title: string; location: string; notes: string; startsAt: string; endsAt: string | null; with: string }[];
  can: { edit: boolean; cards: boolean; leave?: boolean };
  where: Where | null;
  bookings: { activityId: string; name: string; startsAt: string | null; endsAt: string | null; selfBooked: boolean }[];
  history: { id: string; at: string; type: 'activity' | 'meal' | 'site'; place: string; direction: 'in' | 'out'; method: string; outcome: string; message: string; by: string }[];
}

const OUTCOME: Record<string, { label: string; tone: Tone } | undefined> = {
  duplicate: { label: 'Repeat, not counted', tone: 'neutral' },
  review: { label: 'To check', tone: 'warning' },
  rejected: { label: 'Refused', tone: 'error' },
  void: { label: 'Undone', tone: 'neutral' },
};

/** Where they are right now, as one big line (plus any activities). */
function RightNow({ where, tz }: { where: Where; tz: string }) {
  const t = (iso: string | null) => (iso ? timeInZone(iso, tz) : '');
  const site =
    where.site === 'on'
      ? { text: `On site since ${t(where.siteSince)}`, tone: 'success' as const }
      : where.site === 'off'
        ? { text: `Left camp at ${t(where.siteSince)}`, tone: 'neutral' as const }
        : where.site === 'never'
          ? { text: 'Not arrived yet', tone: 'warning' as const }
          : null;
  return (
    <div className="right-now">
      {site && (
        <p className={`right-now-main right-now-${site.tone}`}>
          <Icon name={site.tone === 'success' ? 'success' : site.tone === 'warning' ? 'warning' : 'info'} size={24} />
          {site.text}
        </p>
      )}
      {where.activities.map((a) => (
        <p key={a.key} className="right-now-main right-now-info">
          <Icon name="info" size={24} />
          At {a.name} since {t(a.since)}
        </p>
      ))}
      <p className="meta">
        {where.lastSeen
          ? `Last scanned: ${scanVerb(where.lastSeen.type, where.lastSeen.direction).toLowerCase()} at ${where.lastSeen.contextName}, ${t(where.lastSeen.at)}`
          : 'Not scanned anywhere yet'}
      </p>
    </div>
  );
}

/** When did they leave? Now, or an earlier time today or on another camp day. No reason is asked or kept. */
function LeftCampForm({ days, tz, onSubmit, onCancel }: { days: string[]; tz: string; onSubmit: (at: string | null) => Promise<void>; onCancel: () => void }) {
  const today = todayInZone(tz);
  const [when, setWhen] = useState<'now' | 'earlier'>('now');
  const [day, setDay] = useState(days.includes(today) ? today : (days[0] ?? today));
  const [time, setTime] = useState(() => clockInZone(new Date().toISOString(), tz));
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    let at: string | null = null;
    if (when === 'earlier') {
      if (!/^\d{2}:\d{2}$/.test(time)) return setError('Enter the time they left');
      at = zonedIso(day, time, tz);
      if (Date.parse(at) > Date.now()) return setError("That's in the future");
    }
    setError(undefined);
    setBusy(true);
    try {
      await onSubmit(at);
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'No connection. Check your signal and try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="form" onSubmit={submit} noValidate>
      <p>They’ve gone home and won’t be back. Their departure is recorded and they’re signed out of any activity. They stop being expected at meals after this time.</p>
      <fieldset className="field">
        <legend className="field-label">When did they leave?</legend>
        <Choice type="radio" name="left-when" label="Just now" checked={when === 'now'} onChange={() => setWhen('now')} />
        <Choice type="radio" name="left-when" label="Earlier" checked={when === 'earlier'} onChange={() => setWhen('earlier')} />
      </fieldset>
      {when === 'earlier' && (
        <>
          {days.length > 1 && (
            <Field id="left-day" label="Day">
              <select className="select" value={day} onChange={(e) => setDay(e.target.value)}>
                {days.map((d) => (
                  <option key={d} value={d}>
                    {dayLabel(d, 'long')}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field id="left-time" label="Time" error={error}>
            <input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </Field>
        </>
      )}
      {when === 'now' && error && <p className="field-error">{error}</p>}
      <p className="meta">Only the time is kept, not why they left.</p>
      <div className="btn-row">
        <Button type="submit" kind="primary" busy={busy} busyLabel="Saving…">
          Mark as not returning
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

/** One person on the event: where they are now, their activities and their history. */
export function Person() {
  const { event, can, base } = useEvent();
  const { registrationId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const confirm = useConfirm();
  const [leavingSheet, setLeavingSheet] = useState(false);
  /** The note being written: a new one (of a kind) or one being changed. */
  const [noteSheet, setNoteSheet] = useState<{ kind: NoteInput['kind'] } | { note: Note } | null>(null);
  const path = `/events/${event.id}/registrations/${registrationId}`;
  const { data, error, loading, reload } = useApi<PersonData>(path);
  const fromHome = (location.state as { from?: string } | null)?.from === 'home';
  const back = fromHome ? { to: base || '/', label: 'Home' } : { to: `${base}/people`, label: 'People' };

  const fail = (err: unknown) => toast(err instanceof ApiFailure ? err.message : 'No connection. Check your signal and try again.', { tone: 'error' });

  if (loading && !data)
    return (
      <Loading what="this person">
        <SkeletonHeader />
        <SkeletonRows rows={2} />
        <SkeletonRows rows={4} />
      </Loading>
    );
  if (error)
    return (
      <>
        <PageHeader title="Person" back={back} />
        <LoadError error={error} onRetry={reload} what="this person" message={error.status === 404 ? 'This person is no longer on the event.' : undefined} />
      </>
    );
  if (!data) return null;
  const r = data.registration;
  const fullName = `${r.firstName} ${r.lastName}`.trim();
  const tz = event.timezone;
  const canMark = event.status === 'open' && event.features.site && can('site.scan') && data.where?.site && r.status === 'active' && !r.leftAt;
  const leaving = data.where?.site === 'on';

  async function mark() {
    try {
      const res = await recordByHand(event.id, { contextType: 'site', contextId: null, direction: leaving ? 'out' : 'in', registrationId: r.id });
      if (res.outcome === 'accepted') toast(`${fullName} marked ${leaving ? 'left' : 'arrived'}`);
      else toast(res.message, { tone: 'error' });
      await reload();
    } catch (err) {
      fail(err);
    }
  }

  async function downloadCard() {
    try {
      const res = await api<{ cards: CardPerson[] }>(`/events/${event.id}/credentials/print`, { body: { registrationIds: [r.id] } });
      const card = res.cards[0];
      if (!card) return;
      // The camp's own design, both sides, one card per page.
      const [{ fetchDesign }, { buildPrintPdf }, { ImageCache }] = await Promise.all([
        import('../lanyards/useDesign'),
        import('../lanyards/printPdf'),
        import('../lanyards/render'),
      ]);
      const { design } = await fetchDesign(event.id);
      const bytes = await buildPrintPdf(design, [card], new ImageCache(event.id), { campName: event.name, layout: 'cards', sides: 'both', cutLines: false });
      const url = URL.createObjectURL(new Blob([bytes.slice()], { type: 'application/pdf' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${fullName.replace(/\W+/g, '-')}-lanyard.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      fail(err);
    }
  }

  const setStatus = (status: 'active' | 'withdrawn') => api(path, { method: 'PATCH', body: { status } });

  async function issueCard() {
    try {
      await api(`/events/${event.id}/credentials/issue`, { body: { mode: 'missing', registrationIds: [r.id] } });
      toast('Lanyard issued');
      await reload();
    } catch (err) {
      fail(err);
    }
  }

  async function replaceCard() {
    const ok = await confirm({ title: `Replace ${fullName}'s lanyard?`, body: <p>The current card stops working straight away.</p>, confirm: 'Replace lanyard' });
    if (!ok) return;
    try {
      await api(`/events/${event.id}/credentials/issue`, { body: { mode: 'replace', registrationIds: [r.id] } });
      toast('New lanyard issued');
      await reload();
    } catch (err) {
      fail(err);
    }
  }

  async function withdraw() {
    const ok = await confirm({
      title: `Withdraw ${fullName}?`,
      body: <p>Their card stops scanning. Their records are kept, and you can restore them later.</p>,
      confirm: 'Withdraw',
    });
    if (!ok) return;
    try {
      await setStatus('withdrawn');
      await reload();
      toast(`${fullName} withdrawn`, {
        undo: async () => {
          await setStatus('active');
          await reload();
        },
      });
    } catch (err) {
      fail(err);
    }
  }

  async function undoLeft() {
    try {
      await api(`${path}/left`, { method: 'DELETE' });
      await reload();
      toast(`${fullName} is expected back at camp`);
    } catch (err) {
      fail(err);
    }
  }

  async function saveNote(input: NoteInput) {
    if (noteSheet && 'note' in noteSheet) {
      await api(`/events/${event.id}/notes/${noteSheet.note.id}`, { method: 'PATCH', body: { body: input.body, dueAt: input.dueAt } });
      toast('Note saved');
    } else {
      await api(`${path}/notes`, { body: input });
      toast(input.kind === 'pickup' ? 'Early pickup added' : 'Note added');
    }
    setNoteSheet(null);
    await reload();
  }

  async function tickNote(n: Note, done: boolean) {
    try {
      await api(`/events/${event.id}/notes/${n.id}`, { method: 'PATCH', body: { done } });
      await reload();
    } catch (err) {
      fail(err);
    }
  }

  async function deleteNote(n: Note) {
    const ok = await confirm({ title: `Delete this ${n.kind === 'pickup' ? 'early pickup' : 'note'}?`, body: <p>{n.body}</p>, confirm: 'Delete', danger: true });
    if (!ok) return;
    try {
      await api(`/events/${event.id}/notes/${n.id}`, { method: 'DELETE' });
      toast('Deleted');
      await reload();
    } catch (err) {
      fail(err);
    }
  }

  async function restore() {
    try {
      await setStatus('active');
      await reload();
      toast(`${fullName} is back on the event`);
    } catch (err) {
      fail(err);
    }
  }

  // With nothing to mark, Edit details is the header button; otherwise it's first in the menu.
  const editInHeader = !canMark && data.can.edit;
  const menu: MenuItem[] = [
    data.can.edit && !editInHeader && { label: 'Edit details', to: 'edit' },
    data.can.cards && r.shortCode && { label: 'Download lanyard', onSelect: () => void downloadCard() },
    data.can.cards && r.status === 'active' && !r.shortCode && { label: 'Issue lanyard', onSelect: () => void issueCard() },
    data.can.cards && r.shortCode && { label: 'Replace lanyard…', onSelect: () => void replaceCard() },
    data.can.edit && { label: 'Add note…', onSelect: () => setNoteSheet({ kind: 'note' }) },
    data.can.edit && { label: 'Add early pickup…', onSelect: () => setNoteSheet({ kind: 'pickup' }) },
    data.can.leave && r.status === 'active' && !r.leftAt && { label: 'Left camp, not returning…', onSelect: () => setLeavingSheet(true) },
    data.can.leave && r.status === 'active' && r.leftAt && { label: 'Undo not returning', onSelect: () => void undoLeft() },
    data.can.edit && (r.status === 'active' ? { label: 'Withdraw from event…', onSelect: () => void withdraw() } : { label: 'Restore to event', onSelect: () => void restore() }),
    data.can.edit && {
      label: 'Delete person…',
      danger: true,
      onSelect: async () => {
        const scans = data.history.length;
        const ok = await confirm({
          title: `Delete ${fullName}?`,
          body: <p>Their lanyard{scans ? ` and ${scans} scan${scans === 1 ? '' : 's'}` : ''} are deleted too. This can't be undone. To keep the records, withdraw them instead.</p>,
          confirm: 'Delete person',
          danger: true,
        });
        if (!ok) return;
        try {
          await api(path, { method: 'DELETE' });
          toast(`Deleted ${fullName}`);
          navigate(`${base}/people`, { replace: true });
        } catch (err) {
          fail(err);
        }
      },
    },
  ].filter(Boolean) as MenuItem[];

  // History grouped by day, newest first.
  const days = new Map<string, PersonData['history']>();
  for (const h of data.history) {
    const day = new Date(h.at).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', timeZone: tz });
    days.set(day, [...(days.get(day) ?? []), h]);
  }

  return (
    <>
      <PageHeader
        title={fullName}
        back={back}
        summary={
          <>
            <span>{ROLE_LABEL[r.kind]}</span>
            {r.weekendRole && <span>{r.weekendRole}</span>}
            {r.status === 'withdrawn' && <Badge tone="error">Withdrawn</Badge>}
            {r.status === 'active' && r.leftAt && <Badge tone="warning">Not returning</Badge>}
            {data.notes.some((n) => n.kind === 'pickup' && !n.doneAt) && <Badge tone="warning">Early pickup</Badge>}
          </>
        }
        primary={
          canMark ? (
            <Button kind="primary" busyLabel="Saving…" onAction={mark}>
              {leaving ? 'Mark as left' : 'Mark as arrived'}
            </Button>
          ) : (
            editInHeader && <ButtonLink to="edit">Edit details</ButtonLink>
          )
        }
        menu={menu.length ? menu : undefined}
        menuLabel={`More actions for ${fullName}`}
      />

      {r.status === 'withdrawn' && (
        <Banner
          tone="warning"
          action={
            data.can.edit && (
              <Button small busyLabel="Restoring…" onAction={restore}>
                Restore
              </Button>
            )
          }
        >
          Withdrawn. Their card doesn’t scan.
        </Banner>
      )}

      {r.status === 'active' && r.leftAt && (
        <Banner
          tone="info"
          action={
            data.can.leave && (
              <Button small busyLabel="Saving…" onAction={undoLeft}>
                Undo
              </Button>
            )
          }
        >
          Left camp {dayLabel(dayInZone(r.leftAt, tz))} at {timeInZone(r.leftAt, tz)}, not returning.{' '}
          <span className="meta">Not expected at meals after that. If their card is scanned, the scanner shows a warning.</span>
        </Banner>
      )}

      <Sheet open={leavingSheet} title={`${fullName}: left camp, not returning`} onClose={() => setLeavingSheet(false)}>
        {leavingSheet && (
          <LeftCampForm
            days={eventDays(event.startsOn, event.endsOn)}
            tz={tz}
            onCancel={() => setLeavingSheet(false)}
            onSubmit={async (at) => {
              const res = await api<{ signedOut: number }>(`${path}/left`, { body: at ? { at } : {} });
              setLeavingSheet(false);
              await reload();
              toast(res.signedOut ? `${fullName} marked as not returning. Departure recorded.` : `${fullName} marked as not returning`);
            }}
          />
        )}
      </Sheet>

      <Sheet
        open={!!noteSheet}
        title={noteSheet && 'note' in noteSheet ? `Change ${noteSheet.note.kind === 'pickup' ? 'early pickup' : 'note'}` : `${fullName}: add a note`}
        onClose={() => setNoteSheet(null)}
      >
        {noteSheet && (
          <NoteForm
            days={eventDays(event.startsOn, event.endsOn)}
            tz={tz}
            initial={'note' in noteSheet ? { kind: noteSheet.note.kind, body: noteSheet.note.body, dueAt: noteSheet.note.dueAt } : { kind: noteSheet.kind }}
            editing={'note' in noteSheet}
            submitLabel={'note' in noteSheet ? 'Save' : 'Add'}
            onSubmit={saveNote}
            onCancel={() => setNoteSheet(null)}
          />
        )}
      </Sheet>
      <div className="columns person-columns">
        <div className="sections person-main">
          {data.where && (
            <section className="panel person-now" aria-label="Right now">
              <RightNow where={data.where} tz={tz} />
            </section>
          )}

          {(data.notes.length > 0 || data.can.edit) && (
            <Section
              title={data.notes.length ? `Notes (${data.notes.length})` : 'Notes'}
              id="notes"
              actions={
                data.can.edit && (
                  <span className="btn-row">
                    <Button small kind="ghost" onClick={() => setNoteSheet({ kind: 'pickup' })}>
                      Early pickup
                    </Button>
                    <Button small onClick={() => setNoteSheet({ kind: 'note' })}>
                      <Icon name="plus" />
                      Add note
                    </Button>
                  </span>
                )
              }
            >
              {data.notes.length === 0 ? (
                <p className="meta">No notes. Add one for anything to remember, like a borrowed hat, or an early pickup.</p>
              ) : (
                <ul className="list">
                  {data.notes.map((n) => (
                    <li key={n.id} className={n.doneAt ? 'row person-row is-muted' : 'row person-row'}>
                      <span className="row-main">
                        <span className={n.doneAt ? 'row-title is-struck' : 'row-title'}>{n.body}</span>
                        <span className="row-meta">
                          {[n.kind === 'pickup' ? (n.dueAt ? `Pickup ${whenLabel(n.dueAt, tz)}` : 'Early pickup, no time set') : NOTE_KIND.note, `added ${whenLabel(n.createdAt, tz)}`, n.by && `by ${n.by}`]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                        <span className="badges">
                          <NoteBadges note={n} />
                        </span>
                      </span>
                      {data.can.edit && (
                        <span className="row-side">
                          <Menu
                            label={`Options for note: ${n.body.slice(0, 40)}`}
                            items={[
                              n.doneAt
                                ? { label: 'Mark as not sorted', onSelect: () => void tickNote(n, false) }
                                : { label: n.kind === 'pickup' ? 'Mark as picked up' : 'Mark as sorted', onSelect: () => void tickNote(n, true) },
                              { label: 'Change…', onSelect: () => setNoteSheet({ note: n }) },
                              { label: 'Delete…', danger: true, onSelect: () => void deleteNote(n) },
                            ]}
                          />
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          )}

          {(r.kind === 'adult' || r.weekendRole || data.duties.length > 0) && (
            <Section
              title={data.duties.length ? `Duties (${data.duties.length})` : 'Duties'}
              id="duties"
              actions={
                can('roster.view') && (
                  <ButtonLink small kind="ghost" to={`${base}/people/leader-roster`}>
                    Leader roster
                  </ButtonLink>
                )
              }
            >
              <ul className="list">
                <li className="row person-row">
                  <span className="row-main">
                    <span className="row-title">{r.weekendRole || 'No weekend role'}</span>
                    <span className="row-meta">{r.weekendRole ? 'All weekend' : data.can.edit ? 'Set one with Edit details' : 'Their role for the whole camp'}</span>
                  </span>
                </li>
                {data.duties.map((d, i) => (
                  <li key={i} className="row person-row">
                    <span className="row-main">
                      <span className="row-title">{d.title}</span>
                      <span className="row-meta">
                        {[`${dayLabel(dayInZone(d.startsAt, tz))}, ${timeRange(d.startsAt, d.endsAt, tz)}`, d.location, d.with && `with ${d.with}`].filter(Boolean).join(' · ')}
                      </span>
                      {d.notes && <span className="row-meta">{d.notes}</span>}
                    </span>
                  </li>
                ))}
                {data.duties.length === 0 && (
                  <li className="row person-row">
                    <span className="row-main">
                      <span className="meta">Not on any roster duties.</span>
                    </span>
                  </li>
                )}
              </ul>
            </Section>
          )}

          <Section title={data.bookings.length ? `Activities (${data.bookings.length})` : 'Activities'} id="acts">
            {data.bookings.length === 0 ? (
              <p className="meta">Not signed up for any activities.</p>
            ) : (
              <ul className="list">
                {data.bookings.map((b) => (
                  <li key={b.activityId} className="row person-row">
                    <span className="row-main">
                      <span className="row-title">{b.name}</span>
                      <span className="row-meta">
                        {b.startsAt ? `${dayLabel(dayInZone(b.startsAt, tz))}, ${timeRange(b.startsAt, b.endsAt, tz)}` : 'Any time'}
                        {b.selfBooked ? '' : ' · booked by leaders'}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title={data.history.length ? `History (${data.history.length})` : 'History'} id="history">
            {data.history.length === 0 ? (
              <p className="meta">No scans yet.</p>
            ) : (
              <div className="list person-history">
                {[...days].map(([day, items]) => (
                  <div key={day}>
                    <p className="list-group-heading">{day}</p>
                    <ol>
                      {items.map((h) => {
                        const tag = OUTCOME[h.outcome];
                        const undoable = can('attendance.correct') && h.outcome !== 'void' && h.outcome !== 'rejected';
                        return (
                          <li key={h.id} className={h.outcome === 'accepted' ? 'row person-row' : 'row person-row is-muted'}>
                            <span className="history-time num">{timeInZone(h.at, tz)}</span>
                            <span className="row-main">
                              <span className={h.outcome === 'void' ? 'row-title is-struck' : 'row-title'}>
                                {scanVerb(h.type, h.direction)} · {h.place}
                              </span>
                              <span className="row-meta">
                                {[h.by && `by ${h.by}`, h.method === 'manual' ? 'by hand' : h.method === 'code' ? 'typed code' : null].filter(Boolean).join(' · ')}
                              </span>
                              {tag && (
                                <span>
                                  <Badge tone={tag.tone}>{tag.label}</Badge>
                                </span>
                              )}
                            </span>
                            {undoable && (
                              <span className="row-side">
                                <Menu
                                  label={`Options for ${scanVerb(h.type, h.direction).toLowerCase()} at ${timeInZone(h.at, tz)}`}
                                  items={[
                                    {
                                      label: 'Undo this scan',
                                      danger: true,
                                      onSelect: async () => {
                                        const ok = await confirm({
                                          title: 'Undo this scan?',
                                          body: (
                                            <p>
                                              {scanVerb(h.type, h.direction)} at {h.place}, {timeInZone(h.at, tz)}. It stays in the history, marked as undone.
                                            </p>
                                          ),
                                          confirm: 'Undo scan',
                                          danger: true,
                                        });
                                        if (!ok) return;
                                        try {
                                          await api(`/events/${event.id}/scans/${h.id}/void`, { body: { reason: 'Undone from the person page' } });
                                          toast('Scan undone');
                                          await reload();
                                        } catch (err) {
                                          fail(err);
                                        }
                                      },
                                    },
                                  ]}
                                />
                              </span>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                ))}
              </div>
            )}
          </Section>
        </div>

        <div className="sections person-side">
          <LanyardPanel
            eventId={event.id}
            registrationId={r.id}
            kind={r.kind}
            shortCode={r.shortCode}
            canShowQr={!!data.can.cards}
            actions={
              data.can.cards &&
              (r.shortCode ? (
                <Button small busyLabel="Preparing…" onAction={downloadCard}>
                  <Icon name="download" size={18} />
                  Download
                </Button>
              ) : (
                r.status === 'active' && (
                  <Button small busyLabel="Issuing…" onAction={issueCard}>
                    Issue lanyard
                  </Button>
                )
              ))
            }
          />

          <Section
            title="Details"
            id="details"
            actions={
              data.can.edit && (
                <ButtonLink small kind="ghost" to="edit">
                  Edit
                </ButtonLink>
              )
            }
          >
            <dl className="panel person-dl">
              <div>
                <dt>Name</dt>
                <dd>
                  {r.firstName} {r.lastName}
                </dd>
              </div>
              <div>
                <dt>Participant ID</dt>
                <dd>{r.participantId}</dd>
              </div>
              <div>
                <dt>Role</dt>
                <dd>{ROLE_LABEL[r.kind]}</dd>
              </div>
              <div>
                <dt>Weekend role</dt>
                <dd>{r.weekendRole || <span className="meta">None</span>}</dd>
              </div>
              {data.can.cards && (
                <div>
                  <dt>Lanyard</dt>
                  <dd>{r.shortCode ? <span className="code">{r.shortCode}</span> : 'Not issued'}</dd>
                </div>
              )}
            </dl>
          </Section>
        </div>
      </div>
    </>
  );
}

/** People › person › Edit details. */
export function PersonEdit() {
  const { event, base } = useEvent();
  const { registrationId } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const path = `/events/${event.id}/registrations/${registrationId}`;
  const { data, error, loading, reload } = useApi<PersonData>(path);
  const back = { to: `${base}/people/${registrationId}`, label: 'Back' };
  if (loading && !data)
    return (
      <Loading what="this person">
        <SkeletonHeader />
        <SkeletonRows rows={4} />
      </Loading>
    );
  if (error)
    return (
      <>
        <PageHeader title="Edit details" back={back} />
        <LoadError error={error} onRetry={reload} what="this person" />
      </>
    );
  if (!data) return null;
  return (
    <DetailsForm
      r={data.registration}
      roles={data.weekendRoles}
      back={back}
      onSaved={() => {
        toast('Changes saved');
        navigate(back.to);
      }}
      path={path}
    />
  );
}

function DetailsForm({
  r,
  roles,
  back,
  path,
  onSaved,
}: {
  r: PersonData['registration'];
  roles: string[];
  back: { to: string; label: string };
  path: string;
  onSaved: () => void;
}) {
  const navigate = useNavigate();
  const [f, setF] = useState({
    firstName: r.firstName,
    lastName: r.lastName,
    participantId: r.participantId,
    kind: r.kind,
    weekendRole: r.weekendRole,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const name = `${r.firstName} ${r.lastName}`.trim();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const local: Record<string, string> = {};
    if (!f.firstName.trim()) local.firstName = 'Enter a first name or initial';
    setErrors(local);
    if (Object.keys(local).length) return;
    const body: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(f)) if (v !== undefined && v !== (r as unknown as Record<string, unknown>)[k]) body[k] = v;
    setBusy(true);
    setFailure(null);
    try {
      await api(path, { method: 'PATCH', body });
      onSaved();
    } catch (err) {
      if (err instanceof ApiFailure) {
        setErrors(err.fieldErrors());
        setFailure(err.message);
      } else setFailure('No connection. Check your signal and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Edit details" back={back} summary={name} />
      <form className="form person-form" onSubmit={submit} noValidate>
        {failure && <Banner tone="error">{failure}</Banner>}
        <fieldset className="person-form-group">
          <legend className="person-form-legend">Name</legend>
          <div className="person-form-grid">
            <Field id="p-first" label="First name" error={errors.firstName}>
              <input className="input" value={f.firstName} onChange={set('firstName')} autoComplete="off" />
            </Field>
            <Field id="p-last" label="Last name" optional hint="Or just an initial" error={errors.lastName}>
              <input className="input" value={f.lastName} onChange={set('lastName')} autoComplete="off" />
            </Field>
            <Field id="p-member" label="Participant ID" error={errors.participantId}>
              <input className="input" value={f.participantId} onChange={set('participantId')} autoComplete="off" />
            </Field>
          </div>
        </fieldset>
        <fieldset className="person-form-group">
          <legend className="person-form-legend">At camp</legend>
          <div className="person-form-grid">
            <Field id="p-role" label="Role">
              <select className="select" value={f.kind} onChange={set('kind')}>
                <option value="youth">{ROLE_LABEL.youth}</option>
                <option value="adult">{ROLE_LABEL.adult}</option>
              </select>
            </Field>
            <Field id="p-weekend-role" label="Weekend role" optional hint="Their job for the whole camp, like Catering or First Aid" error={errors.weekendRole}>
              <input className="input" value={f.weekendRole} onChange={set('weekendRole')} list="p-weekend-roles" maxLength={60} autoComplete="off" />
            </Field>
            <datalist id="p-weekend-roles">
              {roles.map((x) => (
                <option key={x} value={x} />
              ))}
            </datalist>
          </div>
        </fieldset>
        <div className="btn-row form-actions">
          <Button type="submit" kind="primary" busy={busy} busyLabel="Saving…">
            Save changes
          </Button>
          <Button onClick={() => navigate(back.to)}>Cancel</Button>
        </div>
      </form>
    </>
  );
}

/**
 * Their role, as on their lanyard, and their lanyard's QR code on screen
 * (to scan straight off this page). The QR is a live lanyard, so only people
 * who can print lanyards see it.
 */
function LanyardPanel({
  eventId,
  registrationId,
  kind,
  shortCode,
  canShowQr,
  actions,
}: {
  eventId: string;
  registrationId: string;
  kind: 'youth' | 'adult';
  shortCode: string | null;
  canShowQr: boolean;
  actions?: ReactNode;
}) {
  const style = roleStyle(kind);
  const [qr, setQr] = useState<boolean[][] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!canShowQr || !shortCode) return;
    let live = true;
    void (async () => {
      try {
        const res = await api<{ cards: { qr: string }[] }>(`/events/${eventId}/credentials/print`, { body: { registrationIds: [registrationId], view: true } });
        const value = res.cards[0]?.qr;
        if (!value) return;
        const { qrModules } = await import('../lanyards/render');
        if (live) setQr(qrModules(value));
      } catch {
        if (live) setFailed(true);
      }
    })();
    return () => {
      live = false;
    };
  }, [eventId, registrationId, shortCode, canShowQr]);
  const word = style.word;
  return (
    <Section title="Lanyard" id="lanyard" actions={actions}>
      <div className="panel person-lanyard">
        <div className="person-lanyard-text">
          <span className="person-section" style={{ background: style.bg, color: style.fg }}>
            {word}
          </span>
          {shortCode ? <p className="code person-code">{shortCode}</p> : <p className="meta">No lanyard issued yet.</p>}
        </div>
        {shortCode && canShowQr ? (
          qr ? (
            <svg className="person-qr" viewBox={`-2 -2 ${qr.length + 4} ${qr.length + 4}`} role="img" aria-label={`Lanyard QR code, ${shortCode}`} shapeRendering="crispEdges">
              <rect x={-2} y={-2} width={qr.length + 4} height={qr.length + 4} fill="#FFFFFF" />
              <path d={qr.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join('')} fill="#000000" />
            </svg>
          ) : (
            <p className="meta person-qr-wait">{failed ? 'The QR code couldn’t be loaded.' : 'Loading the QR code…'}</p>
          )
        ) : null}
      </div>
    </Section>
  );
}
