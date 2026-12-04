import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { matchesSearch } from '../../shared/search';
import { dayInZone, dayLabel, timeInZone, timeRange } from '../../shared/time';
import { Badge, Button, FilterChips, Icon, plural, useRemembered } from '../ui';

export interface RosterDuty {
  id: string;
  title: string;
  location: string;
  notes: string;
  startsAt: string;
  endsAt: string | null;
  people: { registrationId: string; name: string }[];
}
export interface RosterPerson {
  id: string;
  name: string;
  leader: boolean;
  /** Their role for the whole camp, like Catering. Empty for none. */
  weekendRole: string;
}

export const startMs = (d: Pick<RosterDuty, 'startsAt'>) => Date.parse(d.startsAt);
export const endMs = (d: Pick<RosterDuty, 'startsAt' | 'endsAt'>) => (d.endsAt ? Date.parse(d.endsAt) : startMs(d) + 60 * 60_000);
const isOn = (d: RosterDuty, now: number) => startMs(d) <= now && now < endMs(d);

/** The clock, ticking every 30 seconds, so "on now" moves on by itself. */
export function useNow(everyMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

/** Stations (duty titles) in a steady order: alphabetical. */
const stationsOf = (duties: RosterDuty[]) => [...new Set(duties.map((d) => d.title))].sort((a, b) => a.localeCompare(b));

/** Who each person is, and the duty they're on right now (if any). */
export function onDutyNow(duties: RosterDuty[], now: number) {
  const at = new Map<string, RosterDuty>();
  for (const d of duties) if (isOn(d, now)) for (const p of d.people) at.set(p.registrationId, d);
  return at;
}

function Names({ people, base }: { people: RosterDuty['people']; base: string }) {
  if (people.length === 0) return <span className="roster-nobody">Nobody on</span>;
  return (
    <ul className="roster-names">
      {people.map((p) => (
        <li key={p.registrationId}>
          <Link to={`${base}/people/${p.registrationId}`}>{p.name}</Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * Where leaders are right now: each station with who is on it and who is
 * next. Before the camp's shifts start, it shows the first ones.
 */
export function OnDutyNow({ duties, now, tz, base }: { duties: RosterDuty[]; now: number; tz: string; base: string }) {
  const stations = stationsOf(duties)
    .map((title) => {
      const mine = duties.filter((d) => d.title === title).sort((a, b) => startMs(a) - startMs(b));
      return { title, current: mine.filter((d) => isOn(d, now)), next: mine.find((d) => startMs(d) > now) ?? null };
    })
    .filter((s) => s.current.length > 0 || s.next);
  if (stations.length === 0) return null;
  const anyOn = stations.some((s) => s.current.length > 0);
  const when = (d: RosterDuty) => {
    const day = dayInZone(d.startsAt, tz);
    return `${day === dayInZone(new Date(now).toISOString(), tz) ? '' : `${dayLabel(day)}, `}${timeInZone(d.startsAt, tz)}`;
  };
  return (
    <section className="roster-now" aria-labelledby="roster-now-h">
      <div className="roster-now-head">
        <h2 id="roster-now-h">{anyOn ? 'On duty now' : 'Up next'}</h2>
        <span className="meta">
          {anyOn
            ? `${plural(stations.reduce((n, s) => n + s.current.reduce((m, d) => m + d.people.length, 0), 0), 'leader')} on duty at ${timeInZone(new Date(now).toISOString(), tz)}`
            : 'Nobody is rostered on right now'}
        </span>
      </div>
      <div className="roster-now-grid">
        {stations.map((s) => (
          <article key={s.title} className={s.current.length ? 'roster-station is-on' : 'roster-station'} aria-label={s.title}>
            <h3>{s.title}</h3>
            {s.current.length > 0 ? (
              s.current.map((d) => (
                <div key={d.id} className="roster-slot">
                  <p className="roster-slot-label">
                    <span className="roster-live" aria-hidden="true" />
                    Now{d.endsAt ? ` · until ${timeInZone(d.endsAt, tz)}` : ''}
                  </p>
                  <Names people={d.people} base={base} />
                  {d.notes && <p className="roster-slot-note">{d.notes}</p>}
                </div>
              ))
            ) : (
              <p className="meta">Nobody on now</p>
            )}
            {s.next && (
              <div className="roster-slot is-next">
                <p className="roster-slot-label">Next · {when(s.next)}</p>
                <Names people={s.next.people} base={base} />
              </div>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}

/**
 * One day as a grid: a row for each station, a column for each shift time,
 * and the leaders in each cell. The shift on now is highlighted.
 */
export function Timetable({
  duties,
  day,
  tz,
  now,
  base,
  onAdd,
  onEdit,
}: {
  duties: RosterDuty[];
  day: string;
  tz: string;
  now: number;
  base: string;
  onAdd?: (d: RosterDuty) => void;
  onEdit?: (d: RosterDuty) => void;
}) {
  const today = duties.filter((d) => dayInZone(d.startsAt, tz) === day);
  const slotKey = (d: RosterDuty) => `${d.startsAt}|${d.endsAt ?? ''}`;
  const slots = [...new Map(today.map((d) => [slotKey(d), d])).values()].sort((a, b) => startMs(a) - startMs(b) || endMs(a) - endMs(b));
  const stations = stationsOf(today);
  return (
    <div className="table-wrap roster-table-wrap">
      <table className="roster-table">
        <caption className="visually-hidden">Leader roster for {dayLabel(day, 'long')}</caption>
        <thead>
          <tr>
            <th scope="col" className="roster-station-col">
              Station
            </th>
            {slots.map((s) => (
              <th key={slotKey(s)} scope="col" className={isOn(s, now) ? 'is-now' : endMs(s) <= now ? 'is-past' : undefined}>
                <span className="roster-time">{timeInZone(s.startsAt, tz)}</span>
                {s.endsAt && <span className="roster-time-end">to {timeInZone(s.endsAt, tz)}</span>}
                {isOn(s, now) && <span className="roster-now-tag">Now</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {stations.map((title) => (
            <tr key={title}>
              <th scope="row" className="roster-station-col">
                {title}
              </th>
              {slots.map((s) => {
                const cell = today.filter((d) => d.title === title && slotKey(d) === slotKey(s));
                const cls = [isOn(s, now) && 'is-now', endMs(s) <= now && 'is-past', cell.length === 0 && 'is-blank'].filter(Boolean).join(' ') || undefined;
                return (
                  <td key={slotKey(s)} className={cls}>
                    {cell.map((d) => (
                      <div key={d.id} className="roster-cell">
                        <Names people={d.people} base={base} />
                        {d.notes && <p className="roster-cell-note">{d.notes}</p>}
                        {(onAdd || onEdit) && (
                          <div className="roster-cell-actions">
                            {onAdd && (
                              <Button small kind="ghost" aria-label={`Add a leader to ${d.title}, ${timeRange(d.startsAt, d.endsAt, tz)}`} onClick={() => onAdd(d)}>
                                <Icon name="plus" size={16} />
                                Add
                              </Button>
                            )}
                            {onEdit && (
                              <Button small kind="ghost" aria-label={`Edit ${d.title}, ${timeRange(d.startsAt, d.endsAt, tz)}`} onClick={() => onEdit(d)}>
                                Edit
                              </Button>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Every leader (and anyone else rostered): their weekend role, where they are now, and all their shifts. */
export function LeaderTable({
  people,
  duties,
  tz,
  now,
  base,
  query,
  clashIds,
}: {
  people: RosterPerson[];
  duties: RosterDuty[];
  tz: string;
  now: number;
  base: string;
  query: string;
  clashIds: Set<string>;
}) {
  const shifts = new Map<string, RosterDuty[]>();
  for (const d of duties) for (const p of d.people) shifts.set(p.registrationId, [...(shifts.get(p.registrationId) ?? []), d]);
  const at = onDutyNow(duties, now);
  const [show, setShow] = useRemembered<'now' | 'rostered' | 'all'>('roster:leaders:show', 'rostered');
  const everyone = people.filter((p) => p.leader || shifts.has(p.id) || p.weekendRole);
  const groups = { now: everyone.filter((p) => at.has(p.id)), rostered: everyone.filter((p) => shifts.has(p.id)), all: everyone };
  const rows = groups[show]
    .filter((p) => matchesSearch(query, p.name, p.weekendRole, ...(shifts.get(p.id) ?? []).map((d) => d.title)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const filter = (
    <div className="roster-leader-filter">
      <FilterChips
        label="Show"
        value={show}
        onChange={setShow}
        options={[
          { value: 'now', label: 'On duty now', count: groups.now.length },
          { value: 'rostered', label: 'Rostered', count: groups.rostered.length },
          { value: 'all', label: 'All leaders', count: groups.all.length },
        ]}
      />
    </div>
  );
  if (rows.length === 0)
    return (
      <>
        {filter}
        <p className="meta">{query.trim() ? `No one matches "${query}".` : show === 'now' ? 'Nobody is on duty right now.' : 'No leaders yet.'}</p>
      </>
    );
  return (
    <>
      {filter}
      <div className="table-wrap">
        <table className="table roster-leaders">
          <thead>
            <tr>
              <th scope="col">Leader</th>
              <th scope="col">Weekend role</th>
              <th scope="col">Right now</th>
              <th scope="col">Shifts</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const mine = (shifts.get(p.id) ?? []).sort((a, b) => startMs(a) - startMs(b));
              const here = at.get(p.id);
              const next = mine.find((d) => startMs(d) > now);
              return (
                <tr key={p.id} className={clashIds.has(p.id) ? 'is-clash' : undefined}>
                  <th scope="row">
                    <Link to={`${base}/people/${p.id}`}>{p.name}</Link>
                    {clashIds.has(p.id) && (
                      <>
                        {' '}
                        <Badge tone="warning">Clash</Badge>
                      </>
                    )}
                  </th>
                  <td>{p.weekendRole || <span className="meta">None</span>}</td>
                  <td>
                    {here ? (
                      <Badge tone="success">{here.title}</Badge>
                    ) : next ? (
                      <span className="meta">
                        Next: {next.title}, {dayLabel(dayInZone(next.startsAt, tz))} {timeInZone(next.startsAt, tz)}
                      </span>
                    ) : (
                      <span className="meta">{mine.length ? 'Shifts done' : 'Off duty'}</span>
                    )}
                  </td>
                  <td>
                    {mine.length === 0 ? (
                      <span className="meta">No shifts</span>
                    ) : (
                      <ul className="roster-chips">
                        {mine.map((d) => (
                          <li key={d.id} className={isOn(d, now) ? 'is-now' : endMs(d) <= now ? 'is-past' : undefined}>
                            <strong>{d.title}</strong> {dayLabel(dayInZone(d.startsAt, tz))} {timeRange(d.startsAt, d.endsAt, tz).replace(' to ', '–')}
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Leaders grouped by their weekend role (Catering, First Aid…), with where each is right now. */
export function ByWeekendRole({ people, duties, now, base, query }: { people: RosterPerson[]; duties: RosterDuty[]; now: number; base: string; query: string }) {
  const at = onDutyNow(duties, now);
  const count = new Map<string, number>();
  for (const d of duties) for (const p of d.people) count.set(p.registrationId, (count.get(p.registrationId) ?? 0) + 1);
  const shown = people.filter((p) => (p.leader || p.weekendRole) && matchesSearch(query, p.name, p.weekendRole));
  const groups = new Map<string, RosterPerson[]>();
  for (const p of shown) groups.set(p.weekendRole, [...(groups.get(p.weekendRole) ?? []), p]);
  const names = [...groups.keys()].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)));
  if (names.length === 0) return <p className="meta">{query.trim() ? `No one matches "${query}".` : 'No leaders yet.'}</p>;
  return (
    <div className="roster-roles">
      {names.map((role) => {
        const list = groups.get(role)!.sort((a, b) => a.name.localeCompare(b.name));
        return (
          <article key={role || 'none'} className={role ? 'roster-role' : 'roster-role is-none'} aria-label={role || 'No weekend role'}>
            <h3>
              {role || 'No weekend role'} <span className="meta">({list.length})</span>
            </h3>
            <ul>
              {list.map((p) => {
                const here = at.get(p.id);
                const n = count.get(p.id) ?? 0;
                return (
                  <li key={p.id}>
                    <Link to={`${base}/people/${p.id}`}>{p.name}</Link>
                    <span className="roster-role-side">
                      {here ? (
                        <Badge tone="success">
                          <Icon name="success" size={14} /> {here.title}
                        </Badge>
                      ) : (
                        n > 0 && <span className="meta">{plural(n, 'shift')}</span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </article>
        );
      })}
    </div>
  );
}
