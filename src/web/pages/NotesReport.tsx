import { useState } from 'react';
import { Link } from 'react-router';
import { matchesSearch } from '../../shared/search';
import { dayInZone, dayLabel, timeInZone } from '../../shared/time';
import { ApiFailure, api } from '../api';
import { NoteBadges, whenLabel } from '../components/Notes';
import type { Note } from '../components/Notes';
import type { Registration } from '../model';
import type { EventSummary } from '../types';
import { useApi } from '../useApi';
import { Badge, Button, EmptyState, FilterChips, LoadError, Loading, SearchField, StatStrip, Toolbar, plural, useRemembered, useToast } from '../ui';

interface NoteWithPerson extends Note {
  person: { name: string; participantId: string; kind: 'youth' | 'adult'; status: string; leftAt: string | null };
}

const roleWord = (k: 'youth' | 'adult') => (k === 'adult' ? 'Leader' : 'Participant');
const at = (iso: string, tz: string) => `${dayLabel(dayInZone(iso, tz))} ${timeInZone(iso, tz)}`;

/** Reports › Left and withdrawn: everyone who went home early or was withdrawn, with their early pickup notes. */
export function GoneReport({ event }: { event: EventSummary }) {
  const people = useApi<{ registrations: Registration[] }>(`/events/${event.id}/registrations`);
  const notes = useApi<{ notes: NoteWithPerson[] }>(`/events/${event.id}/notes`);
  const [query, setQuery] = useState('');
  const [show, setShow] = useRemembered<'all' | 'left' | 'withdrawn'>(`reports:${event.id}:gone`, 'all');
  const tz = event.timezone;

  if (people.error) return <LoadError error={people.error} onRetry={people.reload} what="people" />;
  if (!people.data) return <Loading what="people" rows={4} />;

  const left = people.data.registrations.filter((r) => r.status === 'active' && r.leftAt).sort((a, b) => (b.leftAt ?? '').localeCompare(a.leftAt ?? ''));
  const withdrawn = people.data.registrations
    .filter((r) => r.status === 'withdrawn')
    .sort((a, b) => (b.withdrawnAt ?? '').localeCompare(a.withdrawnAt ?? '') || a.lastName.localeCompare(b.lastName));
  const pickups = (id: string) => (notes.data?.notes ?? []).filter((n) => n.registrationId === id && n.kind === 'pickup');
  const match = (r: Registration) => matchesSearch(query, `${r.firstName} ${r.lastName}`, r.participantId);

  const group = (title: string, list: Registration[], when: (r: Registration) => string) => {
    const shown = list.filter(match);
    if (shown.length === 0) return null;
    return (
      <div className="list">
        <p className="list-group-heading">
          {title} ({shown.length})
        </p>
        <ul>
          {shown.map((r) => (
            <li key={r.id} className="row">
              <span className="row-main">
                <Link className="row-title" to={`/events/${event.id}/people/${r.id}`}>
                  {r.firstName} {r.lastName}
                </Link>
                <span className="row-meta">{[roleWord(r.kind), r.participantId, when(r)].filter(Boolean).join(' · ')}</span>
                {pickups(r.id).map((n) => (
                  <span key={n.id} className="row-meta">
                    Early pickup{n.dueAt ? ` ${whenLabel(n.dueAt, tz)}` : ''}: {n.body}
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  };

  const total = left.length + withdrawn.length;
  return (
    <div className="sections">
      <StatStrip
        items={[
          { label: 'Left camp, not returning', value: left.length, pressed: show === 'left', onPress: () => setShow(show === 'left' ? 'all' : 'left') },
          { label: 'Withdrawn', value: withdrawn.length, pressed: show === 'withdrawn', onPress: () => setShow(show === 'withdrawn' ? 'all' : 'withdrawn') },
        ]}
      />
      {total === 0 ? (
        <EmptyState title="No one has left or been withdrawn">People marked as left camp, or withdrawn from the event, are listed here.</EmptyState>
      ) : (
        <>
          <Toolbar label="Find someone">
            <SearchField id="gone-q" label="Name or participant ID" value={query} onChange={setQuery} />
          </Toolbar>
          {show !== 'withdrawn' && group('Left camp, not returning', left, (r) => (r.leftAt ? `left ${at(r.leftAt, tz)}` : ''))}
          {show !== 'left' && group('Withdrawn', withdrawn, (r) => (r.withdrawnAt ? `withdrawn ${at(r.withdrawnAt, tz)}` : ''))}
          {query.trim() && ![...left, ...withdrawn].some(match) && <p className="meta">No one matches “{query}”.</p>}
        </>
      )}
    </div>
  );
}

type NoteFilter = 'open' | 'pickup' | 'all';

/** Reports › Notes: every note and early pickup on the camp, to tick off as they're sorted. */
export function NotesReport({ event, canEdit }: { event: EventSummary; canEdit: boolean }) {
  const toast = useToast();
  const notes = useApi<{ notes: NoteWithPerson[] }>(`/events/${event.id}/notes`);
  const [query, setQuery] = useState('');
  const [show, setShow] = useRemembered<NoteFilter>(`reports:${event.id}:notes`, 'open');
  const tz = event.timezone;

  if (notes.error) return <LoadError error={notes.error} onRetry={notes.reload} what="notes" />;
  if (!notes.data) return <Loading what="notes" rows={4} />;

  const all = notes.data.notes;
  const open = all.filter((n) => !n.doneAt);
  const pickups = all.filter((n) => n.kind === 'pickup');
  const shown = (show === 'open' ? open : show === 'pickup' ? pickups : all)
    .filter((n) => matchesSearch(query, n.person.name, n.body, n.person.participantId))
    // Open early pickups first, soonest first; then everything else, newest first.
    .sort((a, b) => {
      const rank = (n: NoteWithPerson) => (n.kind === 'pickup' && !n.doneAt ? 0 : n.doneAt ? 2 : 1);
      return rank(a) - rank(b) || (rank(a) === 0 ? (a.dueAt ?? '9').localeCompare(b.dueAt ?? '9') : b.createdAt.localeCompare(a.createdAt));
    });

  async function tick(n: NoteWithPerson, done: boolean) {
    try {
      await api(`/events/${event.id}/notes/${n.id}`, { method: 'PATCH', body: { done } });
      await notes.reload();
    } catch (err) {
      toast(err instanceof ApiFailure ? err.message : 'No connection. Check your signal and try again.', { tone: 'error' });
    }
  }

  return (
    <div className="sections">
      <StatStrip
        items={[
          { label: 'Not sorted yet', value: open.length, tone: open.length ? 'warning' : 'success' },
          { label: 'Early pickups waiting', value: pickups.filter((n) => !n.doneAt).length },
          { label: 'All notes', value: all.length },
        ]}
      />
      {all.length === 0 ? (
        <EmptyState title="No notes yet">Add a note or an early pickup from someone’s page (People, then their name). They show up here.</EmptyState>
      ) : (
        <>
          <Toolbar label="Filter notes">
            <SearchField id="notes-q" label="Name or note" value={query} onChange={setQuery} />
          </Toolbar>
          <div className="ly-chip-row">
            <FilterChips<NoteFilter>
              label="Show"
              value={show}
              onChange={setShow}
              options={[
                { value: 'open', label: 'Not sorted', count: open.length },
                { value: 'pickup', label: 'Early pickups', count: pickups.length },
                { value: 'all', label: 'All', count: all.length },
              ]}
            />
          </div>
          {shown.length === 0 ? (
            <p className="meta">{query.trim() ? `Nothing matches “${query}”.` : 'Nothing here.'}</p>
          ) : (
            <ul className="list">
              {shown.map((n) => (
                <li key={n.id} className={n.doneAt ? 'row is-muted' : 'row'}>
                  <span className="row-main">
                    <Link className="row-title" to={`/events/${event.id}/people/${n.registrationId}`}>
                      {n.person.name}
                    </Link>
                    <span className={n.doneAt ? 'is-struck' : undefined}>{n.body}</span>
                    <span className="row-meta">
                      {[
                        roleWord(n.person.kind),
                        n.kind === 'pickup' && (n.dueAt ? `pickup ${whenLabel(n.dueAt, tz)}` : 'no pickup time'),
                        `added ${whenLabel(n.createdAt, tz)}`,
                        n.by && `by ${n.by}`,
                        n.doneAt && `sorted ${whenLabel(n.doneAt, tz)}`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    <span className="badges">
                      <NoteBadges note={n} />
                      {n.person.status === 'withdrawn' && <Badge>Withdrawn</Badge>}
                      {n.person.status === 'active' && n.person.leftAt && <Badge>Not returning</Badge>}
                    </span>
                  </span>
                  {canEdit && (
                    <span className="row-side">
                      <Button small kind={n.doneAt ? 'ghost' : 'secondary'} onAction={() => tick(n, !n.doneAt)}>
                        {n.doneAt ? 'Undo' : n.kind === 'pickup' ? 'Picked up' : 'Sorted'}
                      </Button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="meta">{plural(all.length, 'note')} on this camp. To change or delete one, open the person’s page.</p>
        </>
      )}
    </div>
  );
}
