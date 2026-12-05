import { Fragment, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { matchesSearch } from '../../shared/search';
import { dayInZone, dayLabel, timeInZone, todayInZone } from '../../shared/time';
import { usePolling } from '../usePolling';
import { useApi } from '../useApi';
import {
  Badge,
  Button,
  EmptyState,
  FilterChips,
  Icon,
  InfoTip,
  LoadError,
  Loading,
  SearchField,
  Segmented,
  SortHeader,
  StatStrip,
  Toolbar,
  plural,
  sortRows,
  useRemembered,
  useSort,
  useWide,
} from '../ui';
import type { EventSummary } from '../types';

interface MealCol {
  id: string;
  name: string;
  startsAt: string | null;
  status: string;
  served: number;
}
interface Diner {
  id: string;
  name: string;
  participantId: string;
  kind: string;
  weekendRole: string;
  ate: string[];
  firstAt: Record<string, string>;
  /** When they left camp for good; null if they haven't. */
  leftAt?: string | null;
  /** Meals they count towards (not ones after they went home). */
  expected?: string[];
}
interface MealAttendance {
  timezone: string;
  meals: MealCol[];
  people: Diner[];
}

/** How someone did across the chosen meals. */
export type Eaten = 'all' | 'some' | 'none' | 'left';
type Show = Eaten | 'everyone';
type Role = 'all' | 'youth' | 'adult';
type GroupBy = 'none' | 'role' | 'weekend';
type SortKey = 'name' | 'role' | 'weekend' | 'eaten';

/** Ate every chosen meal, some of them, or none. */
/** The chosen meals that count for someone: not the ones after they went home (unless they ate anyway). */
export function dueMeals(ate: readonly string[], chosen: readonly string[], expected?: readonly string[]): string[] {
  return expected ? chosen.filter((id) => expected.includes(id) || ate.includes(id)) : [...chosen];
}

/** Ate every chosen meal they were here for, some, none, or they'd left camp before all of them. */
export function eatenStatus(ate: readonly string[], chosen: readonly string[], expected?: readonly string[]): Eaten {
  const due = dueMeals(ate, chosen, expected);
  if (due.length === 0) return 'left';
  const n = due.filter((id) => ate.includes(id)).length;
  return n === 0 ? 'none' : n === due.length ? 'all' : 'some';
}

/** Words that read naturally for one, two or more meals. */
export function eatenLabels(count: number): Record<Eaten, string> {
  const left = 'Not returning';
  if (count === 1) return { all: 'Eaten', some: 'Eaten', none: 'Not eaten', left };
  if (count === 2) return { all: 'Ate both', some: 'Ate one', none: 'Ate neither', left };
  return { all: `Ate all ${count}`, some: 'Ate some', none: 'Ate none', left };
}

const roleWord = (kind: string) => (kind === 'adult' ? 'Leader' : 'Participant');
const NO_DAY = 'none';
const NO_WEEKEND_ROLE = '\u0000none';

/** Reports › Meals: who has and hasn't eaten, by meal, role and weekend role. */
export function MealReport({ event }: { event: EventSummary }) {
  const att = useApi<MealAttendance>(`/events/${event.id}/meal-attendance`);
  usePolling(att.reload, 30_000);
  const wide = useWide();
  const tz = event.timezone;
  const [day, setDay] = useRemembered<string | null>(`reports:${event.id}:meal-day`, null);
  const [picked, setPicked] = useRemembered<string[]>(`reports:${event.id}:meal-picked`, []);
  const [show, setShow] = useRemembered<Show>(`reports:${event.id}:meal-show`, 'everyone');
  const [role, setRole] = useRemembered<Role>(`reports:${event.id}:meal-role`, 'all');
  const [weekend, setWeekend] = useRemembered<string>(`reports:${event.id}:meal-weekend`, '');
  const [groupBy, setGroupBy] = useRemembered<GroupBy>(`reports:${event.id}:meal-group`, 'none');
  const [query, setQuery] = useState('');
  const { sort, toggle } = useSort<SortKey>('name');

  const meals = useMemo(() => (att.data?.meals ?? []).filter((m) => m.status === 'active'), [att.data]);
  const mealDay = (m: MealCol) => (m.startsAt ? dayInZone(m.startsAt, tz) : NO_DAY);
  const days = [...new Set(meals.map(mealDay))].sort((a, b) => (a === NO_DAY ? 1 : b === NO_DAY ? -1 : a.localeCompare(b)));
  const today = todayInZone(tz);
  const shownDay = day === 'all' || (day && days.includes(day)) ? day : days.includes(today) ? today : 'all';
  const dayMeals = shownDay === 'all' ? meals : meals.filter((m) => mealDay(m) === shownDay);
  const pickedHere = picked.filter((id) => dayMeals.some((m) => m.id === id));
  // Nothing picked means every meal of the day (or the camp).
  const chosen = pickedHere.length ? dayMeals.filter((m) => pickedHere.includes(m.id)) : dayMeals;
  const chosenIds = chosen.map((m) => m.id);
  const labels = eatenLabels(chosen.length);

  if (att.loading && !att.data) return <Loading what="meal report" rows={6} />;
  if (att.error) return <LoadError error={att.error} onRetry={att.reload} what="meal report" />;
  if (meals.length === 0) return <EmptyState title="No meals to report on">Add meals on the Meals page, then scan people as they're served.</EmptyState>;

  const people = att.data!.people;
  const weekendRoles = [...new Set(people.map((p) => p.weekendRole).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const statusOf = new Map(people.map((p) => [p.id, eatenStatus(p.ate, chosenIds, p.expected)]));
  const dueOf = (p: Diner) => dueMeals(p.ate, chosenIds, p.expected);
  const eatenCount = (p: Diner) => chosenIds.filter((id) => p.ate.includes(id)).length;
  const anyLeft = people.some((p) => statusOf.get(p.id) === 'left');

  // Role filters first, so the counts on the status tiles follow them.
  const inRole = people
    .filter((p) => role === 'all' || p.kind === role)
    .filter((p) => !weekend || (weekend === NO_WEEKEND_ROLE ? !p.weekendRole : p.weekendRole === weekend))
    .filter((p) => matchesSearch(query, p.name, p.participantId, p.weekendRole));
  const count = (s: Eaten) => inRole.filter((p) => statusOf.get(p.id) === s).length;
  const counts = { all: count('all'), some: count('some'), none: count('none'), left: count('left') };
  const rows = sortRows(
    inRole.filter((p) => show === 'everyone' || statusOf.get(p.id) === show),
    (p) => (sort.key === 'name' ? p.name : sort.key === 'role' ? roleWord(p.kind) : sort.key === 'weekend' ? p.weekendRole : eatenCount(p)),
    sort.dir,
  );
  const groupOf = (p: Diner) => (groupBy === 'role' ? `${roleWord(p.kind)}s` : groupBy === 'weekend' ? p.weekendRole || 'No weekend role' : '');
  const groups = groupBy === 'none' ? [''] : [...new Set(rows.map(groupOf))].sort((a, b) => (a === 'No weekend role' ? 1 : b === 'No weekend role' ? -1 : a.localeCompare(b)));
  const pick = (s: Eaten) => setShow(show === s ? 'everyone' : s);
  const twoWay = chosen.length === 1; // 'all' and 'some' are the same with one meal
  const perMeal = chosen.length <= 6; // a column per meal while it still fits
  const filtered = role !== 'all' || weekend !== '' || query.trim() !== '' || show !== 'everyone';

  const mealCell = (p: Diner, m: MealCol) =>
    p.firstAt[m.id] ? (
      <span className="meal-ate">
        <Icon name="check" size={16} />
        <span className="visually-hidden">Ate </span>
        {timeInZone(p.firstAt[m.id]!, tz)}
      </span>
    ) : p.expected && !p.expected.includes(m.id) ? (
      <span className="meta">Gone home</span>
    ) : (
      <span className="meta">
        <span aria-hidden="true">–</span>
        <span className="visually-hidden">Not recorded</span>
      </span>
    );
  const badge = (p: Diner) => {
    const s = statusOf.get(p.id)!;
    if (s === 'left') return <Badge>{labels.left}</Badge>;
    const due = dueOf(p).length;
    const text = due < chosen.length ? `Ate ${eatenCount(p)} of ${due}, then left` : chosen.length > 2 && s === 'some' ? `Ate ${eatenCount(p)} of ${chosen.length}` : labels[s];
    return <Badge tone={s === 'all' ? 'success' : s === 'some' ? 'warning' : 'error'}>{text}</Badge>;
  };

  // Who has and hasn't eaten, for each role and weekend role.
  const breakdown = [
    { label: 'Participants', list: people.filter((p) => p.kind !== 'adult') },
    { label: 'Leaders', list: people.filter((p) => p.kind === 'adult') },
    ...weekendRoles.map((r) => ({ label: r, list: people.filter((p) => p.weekendRole === r), weekend: true })),
  ].filter((b) => b.list.length > 0);

  return (
    <div className="meal-report">
      <Toolbar label="Choose meals">
        {days.length > 1 && (
          <FilterChips
            label="Day"
            value={shownDay}
            onChange={setDay}
            options={[
              { value: 'all', label: 'All days', count: meals.length },
              ...days.map((d) => ({ value: d, label: d === NO_DAY ? 'No day set' : d === today ? `Today, ${dayLabel(d)}` : dayLabel(d), count: meals.filter((m) => mealDay(m) === d).length })),
            ]}
          />
        )}
      </Toolbar>
      <div className="meal-report-pick">
        <FilterChips
          multi
          label="Meals to compare"
          value={pickedHere}
          onChange={(v) => setPicked([...picked.filter((id) => !dayMeals.some((m) => m.id === id)), ...v])}
          options={dayMeals.map((m) => ({ value: m.id, label: shownDay === 'all' && m.startsAt ? `${m.name} (${dayLabel(mealDay(m))})` : m.name, count: m.served }))}
        />
        <span className="meta">
          {pickedHere.length ? `Comparing ${plural(chosen.length, 'meal')}` : `All ${plural(chosen.length, 'meal')} ${shownDay === 'all' ? 'at camp' : 'this day'}. Pick meals to compare just those.`}
          {pickedHere.length > 0 && (
            <>
              {' '}
              <Button small kind="ghost" onClick={() => setPicked(picked.filter((id) => !pickedHere.includes(id)))}>
                Use all
              </Button>
            </>
          )}
        </span>
      </div>

      <StatStrip
        items={[
          { label: twoWay ? 'Eaten' : labels.all, value: counts.all, tone: 'success', pressed: show === 'all', onPress: () => pick('all') },
          ...(twoWay ? [] : [{ label: labels.some, value: counts.some, tone: counts.some ? ('warning' as const) : undefined, pressed: show === 'some', onPress: () => pick('some') }]),
          { label: labels.none, value: counts.none, tone: counts.none ? ('error' as const) : 'success', pressed: show === 'none', onPress: () => pick('none') },
          ...(anyLeft ? [{ label: labels.left, value: counts.left, pressed: show === 'left', onPress: () => pick('left'), hint: 'Left camp before these meals' }] : []),
          { label: 'People', value: inRole.length, pressed: show === 'everyone', onPress: () => setShow('everyone') },
        ]}
      />

      <section className="meal-breakdown" aria-labelledby="meal-breakdown-h">
        <div className="section-head section-head-start">
          <h3 id="meal-breakdown-h">
            By role
          </h3>
          <InfoTip label="About this breakdown">For the meals chosen above. Press a row to list just those people.</InfoTip>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Role</th>
                <th scope="col" className="cell-num">
                  {twoWay ? 'Eaten' : labels.all}
                </th>
                {!twoWay && (
                  <th scope="col" className="cell-num">
                    {labels.some}
                  </th>
                )}
                <th scope="col" className="cell-num">
                  {labels.none}
                </th>
                {anyLeft && (
                  <th scope="col" className="cell-num">
                    {labels.left}
                  </th>
                )}
                <th scope="col" className="cell-num">
                  People
                </th>
              </tr>
            </thead>
            <tbody>
              {breakdown.map((b) => {
                const n = (s: Eaten) => b.list.filter((p) => statusOf.get(p.id) === s).length;
                const on = 'weekend' in b ? weekend === b.label && role === 'all' : role === (b.label === 'Leaders' ? 'adult' : 'youth') && !weekend;
                return (
                  <tr key={`${'weekend' in b ? 'w' : 'r'}:${b.label}`} className={on ? 'is-selected' : undefined}>
                    <th scope="row">
                      <button
                        type="button"
                        className="link-button"
                        aria-pressed={on}
                        onClick={() => {
                          if (on) {
                            setRole('all');
                            setWeekend('');
                          } else if ('weekend' in b) {
                            setRole('all');
                            setWeekend(b.label);
                          } else {
                            setWeekend('');
                            setRole(b.label === 'Leaders' ? 'adult' : 'youth');
                          }
                        }}
                      >
                        {b.label}
                      </button>
                      {'weekend' in b && <span className="meta"> · weekend role</span>}
                    </th>
                    <td className="cell-num">{n('all')}</td>
                    {!twoWay && <td className="cell-num">{n('some')}</td>}
                    <td className="cell-num">{n('none') ? <strong>{n('none')}</strong> : 0}</td>
                    {anyLeft && <td className="cell-num">{n('left')}</td>}
                    <td className="cell-num">{b.list.length}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <Toolbar label="Filter people">
        <SearchField id="meal-report-q" label="Find a name" value={query} onChange={setQuery} slash />
        <FilterChips
          label="Role"
          value={role}
          onChange={setRole}
          options={[
            { value: 'all', label: 'Everyone' },
            { value: 'youth', label: 'Participants' },
            { value: 'adult', label: 'Leaders' },
          ]}
        />
        {weekendRoles.length > 0 && (
          <label className="meal-report-select">
            <span className="visually-hidden">Weekend role</span>
            <select className="select" value={weekend} onChange={(e) => setWeekend(e.target.value)}>
              <option value="">Any weekend role</option>
              {weekendRoles.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
              <option value={NO_WEEKEND_ROLE}>No weekend role</option>
            </select>
          </label>
        )}
        <Segmented
          label="Group by"
          value={groupBy}
          onChange={setGroupBy}
          options={[
            { value: 'none', label: 'No groups' },
            { value: 'role', label: 'Role' },
            ...(weekendRoles.length ? [{ value: 'weekend' as const, label: 'Weekend role' }] : []),
          ]}
        />
        <div className="toolbar-end">
          {filtered && (
            <Button
              small
              kind="ghost"
              onClick={() => {
                setRole('all');
                setWeekend('');
                setQuery('');
                setShow('everyone');
              }}
            >
              Clear filters
            </Button>
          )}
          <span className="meta" aria-live="polite">
            {plural(rows.length, 'person', 'people')}
          </span>
          <a className="btn btn-secondary btn-small" href={`/api/events/${event.id}/exports/meal-attendance.csv`} download>
            <Icon name="download" />
            CSV<span className="visually-hidden"> download: who ate each meal</span>
          </a>
        </div>
      </Toolbar>

      {rows.length === 0 ? (
        <EmptyState title="No one matches">{show === 'none' ? 'Everyone shown has eaten.' : 'Try another name or role, or clear the filters.'}</EmptyState>
      ) : wide ? (
        <div className="table-wrap">
          <table className="table meal-report-table">
            <thead>
              <tr>
                <SortHeader label="Name" column="name" sort={sort} onSort={toggle} />
                <SortHeader label="Role" column="role" sort={sort} onSort={toggle} />
                <SortHeader label="Weekend role" column="weekend" sort={sort} onSort={toggle} />
                {perMeal &&
                  chosen.map((m) => (
                    <th key={m.id} scope="col">
                      {m.name}
                    </th>
                  ))}
                <SortHeader label="Meals" column="eaten" sort={sort} onSort={toggle} />
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => {
                const list = rows.filter((p) => groupOf(p) === g);
                return (
                  <Fragment key={g || 'all'}>
                    {g && (
                      <tr className="table-group">
                        <th scope="rowgroup" colSpan={4 + (perMeal ? chosen.length : 0)}>
                          {g} <span className="meta">· {plural(list.length, 'person', 'people')}, {list.filter((p) => statusOf.get(p.id) === 'none').length} {labels.none.toLowerCase()}</span>
                        </th>
                      </tr>
                    )}
                    {list.map((p) => (
                      <tr key={p.id}>
                        <th scope="row">
                          <Link to={`/events/${event.id}/people/${p.id}`}>{p.name}</Link>
                        </th>
                        <td>{roleWord(p.kind)}</td>
                        <td>{p.weekendRole || <span className="meta">None</span>}</td>
                        {perMeal &&
                          chosen.map((m) => (
                            <td key={m.id} className="pf-nowrap">
                              {mealCell(p, m)}
                            </td>
                          ))}
                        <td>{badge(p)}</td>
                      </tr>
                    ))}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="reports-groups">
          {groups.map((g) => {
            const list = rows.filter((p) => groupOf(p) === g);
            return (
              <div key={g || 'all'} className="list">
                {g && <p className="list-group-heading">{`${g} · ${plural(list.length, 'person', 'people')}`}</p>}
                <ul>
                  {list.map((p) => (
                    <li key={p.id} className="row">
                      <span className="row-main">
                        <Link className="row-title" to={`/events/${event.id}/people/${p.id}`}>
                          {p.name}
                        </Link>
                        <span className="row-meta">
                          {[roleWord(p.kind), p.weekendRole || null, chosen.length > 1 ? chosen.filter((m) => !p.ate.includes(m.id) && dueOf(p).includes(m.id)).map((m) => `missed ${m.name}`).join(', ') || null : null].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <span className="row-side">{badge(p)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
