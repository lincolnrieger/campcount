import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ApiFailure, api } from '../api';
import { Badge, Banner, Button, EmptyState, Icon, Loading, PageHeader, SearchField, Segmented, SkeletonRows, Toolbar, useRemembered } from '../ui';
import type { Tone } from '../ui';
import type { EventSummary } from '../types';
import { useApi } from '../useApi';
import { scanVerb } from '../model';

interface ScanEntry {
  kind: 'scan';
  id: string;
  at: string;
  eventId: string;
  eventName: string;
  person: string;
  registrationId: string | null;
  place: string;
  contextType: 'activity' | 'meal' | 'site';
  direction: 'in' | 'out';
  method: string;
  outcome: string;
  note: string;
  actor: string;
}
interface ChangeEntry {
  kind: 'change';
  id: string;
  at: string;
  eventId: string | null;
  eventName: string | null;
  action: string;
  actorType: string;
  actor: string;
  targetType: string | null;
  target: string;
  detail: Record<string, unknown>;
}
type Entry = ScanEntry | ChangeEntry;

/** Plain-English verbs for audit actions; anything unlisted shows its code. */
const ACTIONS: Record<string, string> = {
  'auth.sign_in': 'signed in',
  'auth.password_failed': 'entered a wrong password for',
  'auth.password_set': 'set their password',
  'auth.password_changed': 'changed their password',
  'auth.password_reset': 'reset their password from a link',
  'user.signup': 'signed up',
  'user.create': 'created an account for',
  'user.rename': 'renamed',
  'user.delete': 'deleted the account of',
  'user.anonymise': 'removed the account of',
  'user.status': 'changed account status of',
  'password_link.setup': 'made a set-up link for',
  'password_link.reset': 'made a password reset link for',
  'assignment.grant': 'gave a role to',
  'assignment.revoke': 'removed a role from',
  'assignment.change': 'changed the role of',
  'event.create': 'created the event',
  'event.update': 'changed the settings of',
  'event.transition': 'changed the status of',
  'activity.create': 'added the activity',
  'activity.update': 'changed the activity',
  'activity.delete': 'deleted the activity',
  'meal.create': 'added the meal',
  'meal.update': 'changed the meal',
  'meal.delete': 'deleted the meal',
  'station.create': 'set up the station',
  'station.pair': 'paired a device for the station',
  'station.revoke': 'stopped the station',
  'station.update': 'changed the station',
  'station.reopen': 'reopened the station',
  'booking.self': 'booked an activity for',
  'booking.self_cancel': 'cancelled an activity booking for',
  'booking.add': 'booked an activity for',
  'booking.remove': 'removed an activity booking for',
  'signup.new_link': 'made a new sign-up link for',
  'roster.import': 'imported the roster',
  'registration.update': 'edited the details of',
  'registration.left_camp': 'marked as left camp, not returning:',
  'note.create': 'added a note about',
  'note.update': 'changed a note about',
  'note.delete': 'deleted a note about',
  'registration.returned': 'undid left camp for',
  'registration.add': 'added a person to the event:',
  'registration.request': 'sent a registration from the registration page',
  'registration.approve': 'approved the registration of',
  'registration.decline': 'declined a registration',
  'registration.settings': 'changed the registration page for',
  'registration.delete': 'deleted a person from the event',
  'dietary.update': 'updated the dietary needs of',
  'credentials.issue': 'issued lanyard cards',
  'credentials.replace': 'replaced lanyard cards',
  'credentials.print': 'opened lanyard cards',
  'credentials.view': 'viewed a lanyard QR code',
  'credentials.links': 'opened participant links',
  'scan.void': 'undid a scan',
  'reconciliation.sign_out_all': 'signed everyone out of',
  'export.download': 'downloaded a report',
  'preview.start': 'started viewing as a role',
  'preview.stop': 'stopped viewing as a role',
  'demo.create': 'created a demo camp',
  'demo.delete': 'deleted a demo camp',
  'retention.purge_sensitive': 'deleted sensitive data on schedule',
  'retention.purge_records': 'deleted old records on schedule',
};

const FIELD_WORDS: Record<string, string> = {
  participantId: 'participant ID',
  firstName: 'first name',
  preferredName: 'goes-by name',
  lastName: 'last name',
  kind: 'youth or leader',
  groupName: 'group',
  photoConsent: 'photo consent',
  startsAt: 'time',
  endsAt: 'end time',
  trackSignOut: 'sign-out',
  allowRepeat: 'repeats',
  capacityPolicy: 'capacity rule',
};

function describeDetail(e: ChangeEntry): string {
  const d = e.detail;
  const bits: string[] = [];
  if (typeof d.role === 'string') bits.push(`role ${d.role.replace(/_/g, ' ')}`);
  if (typeof d.from === 'string' && typeof d.to === 'string') bits.push(`${d.from.replace(/_/g, ' ')} to ${d.to.replace(/_/g, ' ')}`);
  if (typeof d.count === 'number') bits.push(`${d.count} ${d.count === 1 ? 'item' : 'items'}`);
  if (typeof d.scans === 'number') bits.push(`${d.scans} scan${d.scans === 1 ? '' : 's'} deleted`);
  if (typeof d.fields === 'string' && d.fields) bits.push(`changed ${d.fields.split(',').map((f) => FIELD_WORDS[f] ?? f).join(', ')}`);
  if (typeof d.method === 'string') bits.push(`with ${d.method.replace(/-/g, ' ')}`);
  if (typeof d.name === 'string' && d.name !== e.target) bits.push(d.name);
  return bits.join(', ');
}

const OUTCOME: Record<string, { label: string; tone: Tone } | undefined> = {
  duplicate: { label: 'Repeat, not counted', tone: 'neutral' },
  review: { label: 'To check', tone: 'warning' },
  rejected: { label: 'Refused', tone: 'error' },
  void: { label: 'Undone', tone: 'neutral' },
};

/** Admin › Activity log (not in the menus; open /admin/log): every scan and every change, newest first, as plain sentences. */
export function AdminLog() {
  const events = useApi<{ events: EventSummary[] }>('/events');
  const [eventId, setEventId] = useRemembered('log:event', '');
  const [kind, setKind] = useRemembered<'all' | 'scans' | 'changes'>('log:kind', 'all');
  const [q, setQ] = useRemembered('log:q', '');
  const [query, setQuery] = useState(q.trim());
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  // Search as you type, a moment after typing stops.
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const load = useCallback(
    async (before: string | null) => {
      const params = new URLSearchParams({ kind });
      if (eventId) params.set('eventId', eventId);
      if (query) params.set('q', query);
      if (before) params.set('before', before);
      const res = await api<{ entries: Entry[]; nextBefore: string | null }>(`/admin/log?${params}`);
      setEntries((old) => (before ? [...(old ?? []), ...res.entries] : res.entries));
      setNext(res.nextBefore);
    },
    [kind, eventId, query],
  );

  useEffect(() => {
    setEntries(null);
    setError(null);
    load(null).catch((err) => setError(err instanceof ApiFailure ? err.message : 'Could not load the log.'));
  }, [load]);

  const dayOf = (iso: string) => new Date(iso).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Australia/Adelaide' });
  const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: 'Australia/Adelaide' });
  const days = new Map<string, Entry[]>();
  for (const e of entries ?? []) days.set(dayOf(e.at), [...(days.get(dayOf(e.at)) ?? []), e]);
  const filtered = Boolean(eventId || q || kind !== 'all');
  // A camp remembered from earlier that no longer exists: don't filter by it.
  useEffect(() => {
    if (eventId && events.data && !events.data.events.some((e) => e.id === eventId)) setEventId('');
  }, [eventId, events.data, setEventId]);

  return (
    <>
      <PageHeader
        title="Activity log"
        back={{ to: '/admin', label: 'Admin' }}
        summary={entries ? `${entries.length}${next ? '+' : ''} entries · Adelaide time` : 'Adelaide time'}
        help="Every scan and every change, newest first."
      />
      <div className="pf-stack">
        <Toolbar sticky label="Filter the log">
          <SearchField id="log-q" label="Search person, place, staff member or action" placeholder="Search the log" value={q} onChange={setQ} slash />
          <select className="select" aria-label="Camp" value={eventId} onChange={(e) => setEventId(e.target.value)}>
            <option value="">All camps</option>
            {events.data?.events.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
          <Segmented
            label="Show"
            value={kind}
            onChange={setKind}
            options={[
              { value: 'all', label: 'Everything' },
              { value: 'scans', label: 'Scans' },
              { value: 'changes', label: 'Changes' },
            ]}
          />
          {filtered && (
            <div className="toolbar-end">
              <Button
                small
                kind="ghost"
                onClick={() => {
                  setQ('');
                  setEventId('');
                  setKind('all');
                }}
              >
                Clear filters
              </Button>
            </div>
          )}
        </Toolbar>
        {error && (
          <Banner
            tone="error"
            action={
              <Button
                small
                busyLabel="Trying again…"
                onAction={async () => {
                  setError(null);
                  await load(entries && entries.length ? next : null).catch(() => setError('Check your signal and try again.'));
                }}
              >
                Try again
              </Button>
            }
          >
            Couldn't load the log. <span className="meta">{error}</span>
          </Banner>
        )}
        {!entries && !error && (
          <Loading what="the log">
            <SkeletonRows rows={10} />
          </Loading>
        )}
        {entries && entries.length === 0 && <EmptyState title={`Nothing recorded${query ? ` matching "${query}"` : ''}`}>{query ? 'Try another search.' : undefined}</EmptyState>}
        {entries && entries.length > 0 && (
          <div className="list pf-log">
            {[...days].map(([day, items]) => (
              <section key={day} aria-label={day}>
                <h2 className="list-group-heading pf-log-day">
                  {day} <span className="pf-group-count">{items.length}</span>
                </h2>
                <ol>
                  {items.map((e) => {
                    const outcome = e.kind === 'scan' ? OUTCOME[e.outcome] : undefined;
                    const detail = e.kind === 'change' ? describeDetail(e) : null;
                    const meta = [
                      e.kind === 'scan'
                        ? [
                            e.actor ? `scanned by ${e.actor}` : 'scanned',
                            e.method === 'manual' ? 'by hand' : e.method === 'code' ? 'typed code' : e.method === 'correction' ? 'correction' : null,
                            e.note || null,
                          ]
                            .filter(Boolean)
                            .join(', ')
                        : detail,
                      !eventId ? e.eventName : null,
                    ]
                      .filter(Boolean)
                      .join(' · ');
                    return (
                      <li key={e.id} className={outcome ? 'pf-log-row is-muted' : 'pf-log-row'}>
                        <time className="pf-log-time num" dateTime={e.at}>
                          {timeOf(e.at)}
                        </time>
                        <span className={e.kind === 'scan' ? 'pf-log-kind pf-log-kind-scan' : 'pf-log-kind'} aria-hidden="true">
                          <Icon name={e.kind === 'scan' ? 'scan' : 'clipboard'} size={16} />
                        </span>
                        <span className="pf-log-text">
                          {e.kind === 'scan' ? (
                            <span>
                              <strong>{e.registrationId && e.eventId ? <Link className="log-person" to={`/events/${e.eventId}/people/${e.registrationId}`}>{e.person}</Link> : e.person}</strong>{' '}
                              {scanVerb(e.contextType, e.direction).toLowerCase()}{' '}
                              {e.contextType === 'meal' ? 'at' : e.contextType === 'site' ? 'at the' : e.direction === 'in' ? 'to' : 'of'} {e.contextType === 'site' ? 'gate' : e.place}
                            </span>
                          ) : (
                            <span>
                              <strong>{e.actor || 'Someone'}</strong> {ACTIONS[e.action] ?? e.action.replace(/[._]/g, ' ')} {e.target}
                            </span>
                          )}
                          {meta && <span className="pf-log-meta">{meta}</span>}
                        </span>
                        {outcome && (
                          <span className="pf-log-badge">
                            <Badge tone={outcome.tone}>{outcome.label}</Badge>
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </section>
            ))}
            {next && (
              <div className="list-more">
                <Button
                  busy={loadingMore}
                  busyLabel="Loading…"
                  onClick={async () => {
                    setLoadingMore(true);
                    await load(next).catch(() => setError("Couldn't load more. Check your signal."));
                    setLoadingMore(false);
                  }}
                >
                  Load more
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
