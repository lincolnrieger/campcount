import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router';
import type { CardPerson, LanyardDesign } from '../../shared/lanyardDesign';
import { matchesSearch, searchRank } from '../../shared/search';
import { ApiFailure, api } from '../api';
import { EMPTY_PERSON, PersonFields, personBody } from '../components/PersonFields';
import type { PersonForm } from '../components/PersonFields';
import { loadFonts } from '../lanyards/fonts';
import type { PrintLayout, PrintSides } from '../lanyards/printPdf';
import { ImageCache, designFonts } from '../lanyards/render';
import { fetchDesign } from '../lanyards/useDesign';
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  ErrorSummary,
  Field,
  FilterChips,
  Icon,
  LoadError,
  Loading,
  Menu,
  Notice,
  PageHeader,
  SearchField,
  Segmented,
  Sheet,
  Toolbar,
  plural,
  useConfirm,
  useRemembered,
  useToast,
} from '../ui';
import { useEvent } from './EventLayout';
import { LanyardTabs } from './LanyardPrint';

interface Spare {
  id: string;
  number: number;
  kind: 'youth' | 'adult';
  style: { word: string; bg: string; fg: string };
  shortCode: string;
  createdAt: string;
  printedAt: string | null;
  linkedAt: string | null;
  person: { registrationId: string; name: string } | null;
  working: boolean;
  /** The lanyard this spare replaced, if it replaced one. */
  originalShortCode: string | null;
}
interface Registration {
  id: string;
  participantId: string;
  firstName: string;
  lastName: string;
  kind: 'youth' | 'adult';
  status: string;
  shortCode: string | null;
}

type Show = 'free' | 'linked' | 'all';
const fail = (err: unknown) => (err instanceof ApiFailure ? err.message : 'No connection. Check your signal and try again.');
const roleWord = (k: 'youth' | 'adult') => (k === 'adult' ? 'leader' : 'participant');
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
/** Match a typed code however it's spaced or dashed. */
const bare = (s: string) => s.replace(/[^a-z0-9]/gi, '').toUpperCase();

/**
 * People › Lanyards › Spare cards: blank lanyards printed ahead of time, then
 * linked on the day to someone who registers late or forgot their lanyard.
 */
export function SpareCards() {
  const { event, can, base } = useEvent();
  const toast = useToast();
  const confirm = useConfirm();
  const path = `/events/${event.id}`;
  const editable = event.status === 'draft' || event.status === 'open';
  const [spares, setSpares] = useState<Spare[] | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [query, setQuery] = useState('');
  const [show, setShow] = useRemembered<Show>(`spares:${event.id}:show`, 'free');
  const [linking, setLinking] = useState<Spare | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  // Printed the same way as the Print tab.
  const [layout] = useRemembered<PrintLayout>(`lanyard-print:${event.id}:layout`, 'sheet');
  const [sides] = useRemembered<PrintSides>(`lanyard-print:${event.id}:sides`, 'both');
  const [cutLines] = useRemembered(`lanyard-print:${event.id}:cut`, true);
  const images = useMemo(() => new ImageCache(event.id), [event.id]);

  const load = useCallback(async () => {
    try {
      const res = await api<{ cards: Spare[] }>(`${path}/spare-cards`);
      setSpares(res.cards);
      setFailure(null);
    } catch (err) {
      setFailure(err instanceof ApiFailure ? err : new ApiFailure(0, 'offline', 'No connection.'));
    }
  }, [path]);
  useEffect(() => {
    void load();
  }, [load]);

  const header = (
    <>
      <PageHeader
        title="Lanyards"
        back={{ to: `${base}/people`, label: 'People' }}
        summary={spares && spares.length > 0 ? `${plural(spares.length, 'spare card')} · ${spares.filter((s) => !s.linkedAt).length} not linked` : undefined}
        help={
          <>
            Spare cards are printed with no name. On the day, give one to someone who registers late or forgot their lanyard, write their name on it, and link it to them here.
            Until it’s linked, a spare card doesn’t scan as anyone. Linking it makes it their lanyard, and any lanyard they had stops working. If they find their own
            lanyard, choose Back to their own lanyard: it works again and the spare goes back in the pile.
          </>
        }
      />
      <LanyardTabs base={base} current="spares" />
    </>
  );

  if (!can('credentials.manage'))
    return (
      <>
        {header}
        <Notice tone="error">
          <p>You don’t have permission to manage lanyards.</p>
        </Notice>
      </>
    );
  if (failure && !spares)
    return (
      <>
        {header}
        <LoadError error={failure} onRetry={load} what="spare cards" />
      </>
    );
  if (!spares)
    return (
      <>
        {header}
        <Loading what="spare cards" />
      </>
    );

  const free = spares.filter((s) => !s.linkedAt);
  const q = bare(query);
  const shown = spares.filter(
    (s) =>
      (show === 'all' || (show === 'free' ? !s.linkedAt : !!s.linkedAt)) &&
      (!query.trim() || bare(s.shortCode).includes(q) || String(s.number) === query.trim() || (s.person && matchesSearch(query, s.person.name))),
  );
  const unprinted = free.filter((s) => !s.printedAt);

  async function download(cards: Spare[]) {
    setProgress(0);
    try {
      const [{ design }, res, { buildPrintPdf }] = await Promise.all([
        fetchDesign(event.id) as Promise<{ design: LanyardDesign }>,
        api<{ cards: (CardPerson & { id: string })[] }>(`${path}/spare-cards/print`, { body: { ids: cards.map((s) => s.id) } }),
        import('../lanyards/printPdf'),
      ]);
      await Promise.all([loadFonts(designFonts(design)), images.loadAll(design)]);
      const bytes = await buildPrintPdf(design, res.cards, images, { campName: event.name, layout, sides, cutLines }, (n) => setProgress(n));
      const url = URL.createObjectURL(new Blob([bytes.slice()], { type: 'application/pdf' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${slug(event.name)}-spare-lanyards.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      if (res.cards.length) await api(`${path}/spare-cards/printed`, { body: { ids: res.cards.map((s) => s.id), printed: true } }).catch(() => undefined);
      toast(`PDF ready: ${plural(res.cards.length, 'spare card')}. Print at 100% (actual size), and keep them somewhere safe.`);
      await load();
    } catch (err) {
      toast(err instanceof ApiFailure ? err.message : 'The PDF couldn’t be made. Try again.', { tone: 'error' });
    } finally {
      setProgress(null);
    }
  }

  async function giveBack(s: Spare) {
    const name = s.person?.name ?? 'them';
    const ok = await confirm({
      title: s.originalShortCode ? `Back to ${name}’s own lanyard?` : `Unlink spare ${s.number}?`,
      body: s.originalShortCode ? (
        <p>
          Their own lanyard ({s.originalShortCode}) works again, and spare {s.number} stops working for them and goes back with the spare cards, ready to give to someone else.
          Take the spare back from them.
        </p>
      ) : (
        <p>
          Spare {s.number} stops working for {name} and goes back with the spare cards. They didn’t have a lanyard before this one, so they’ll have none until you link or
          print one.
        </p>
      ),
      confirm: s.originalShortCode ? 'Use their own lanyard' : 'Unlink',
    });
    if (!ok) return;
    try {
      const res = await api<{ restored: boolean }>(`${path}/spare-cards/${s.id}/return`, { body: {} });
      toast(res.restored ? `${name}’s own lanyard works again. Spare ${s.number} is back with the spares.` : `Spare ${s.number} is back with the spares`);
      await load();
    } catch (err) {
      toast(fail(err), { tone: 'error' });
    }
  }

  async function throwAway(s: Spare) {
    const ok = await confirm({
      title: `Throw away spare ${s.number}?`,
      body: <p>Card {s.shortCode} will never work, even if someone finds it. Do this for a lost card, or one you won’t use.</p>,
      confirm: 'Throw away',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`${path}/spare-cards/${s.id}`, { method: 'DELETE' });
      toast(`Spare ${s.number} thrown away`);
      await load();
    } catch (err) {
      toast(fail(err), { tone: 'error' });
    }
  }

  return (
    <>
      {header}
      <div className="sections">
        {editable ? <MakeSpares path={path} onMade={load} /> : <Banner tone="info">This event is closed. Reopen it to make or link spare cards.</Banner>}

        {spares.length === 0 ? (
          <EmptyState title="No spare cards yet">Make some above, print them, and keep them with the sign-in desk.</EmptyState>
        ) : (
          <section className="spare-list" aria-label="Spare cards">
            <Toolbar label="Find a spare card">
              <SearchField id="spare-q" label="Card code, number or name" placeholder="Code on the card, or a name" value={query} onChange={setQuery} slash />
            </Toolbar>
            <div className="ly-chip-row">
              <FilterChips<Show>
                label="Show"
                value={show}
                onChange={setShow}
                options={[
                  { value: 'free', label: 'Not linked', count: free.length },
                  { value: 'linked', label: 'Linked', count: spares.length - free.length },
                  { value: 'all', label: 'All', count: spares.length },
                ]}
              />
            </div>
            {shown.length === 0 ? (
              <p className="meta">{query.trim() ? `No spare card matches “${query}”.` : 'None here.'}</p>
            ) : (
              <ul className="list">
                {shown.map((s) => (
                  <li key={s.id} className="row">
                    <span className="row-main">
                      <span className="row-title">
                        Spare {s.number} <span className="meta">· {s.shortCode}</span>
                      </span>
                      <span className="row-meta">
                        {s.style.word}
                        {s.person ? (
                          <>
                            {' · '}Linked to <Link to={`${base}/people/${s.person.registrationId}`}>{s.person.name}</Link>
                          </>
                        ) : s.printedAt ? (
                          ' · Printed'
                        ) : (
                          ' · Not printed'
                        )}
                      </span>
                    </span>
                    {!s.working ? <Badge tone="warning">Doesn’t scan</Badge> : s.linkedAt ? <Badge tone="success">Linked</Badge> : null}
                    {editable && !s.linkedAt && (
                      <Button small onClick={() => setLinking(s)}>
                        Link
                      </Button>
                    )}
                    {editable && (
                      <Menu
                        label={`More actions for spare ${s.number}`}
                        items={[
                          !!s.linkedAt &&
                            s.working && {
                              label: s.originalShortCode ? 'Back to their own lanyard…' : 'Unlink and put back…',
                              onSelect: () => void giveBack(s),
                            },
                          !!s.linkedAt && { label: 'Link to someone else…', onSelect: () => setLinking(s) },
                          !s.linkedAt && { label: 'Print this card', onSelect: () => void download([s]) },
                          !s.linkedAt && { label: 'Throw away…', danger: true, onSelect: () => void throwAway(s) },
                        ]}
                      />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {free.length > 0 && (
          <div className="selection-bar ly-actionbar" role="region" aria-label="Print spare cards">
            <span className="selection-count" aria-live="polite">
              {progress !== null ? `Making PDF… ${progress}` : unprinted.length ? `${unprinted.length} not printed` : `All ${free.length} printed`}
            </span>
            <div className="selection-actions">
              {unprinted.length > 0 && unprinted.length < free.length && (
                <Button small kind="ghost" className="ly-bar-ghost" disabled={progress !== null} onAction={() => download(free)}>
                  Print all {free.length}
                </Button>
              )}
              <Button
                kind="primary"
                small
                disabled={progress !== null}
                busy={progress !== null}
                busyLabel="Making PDF…"
                onAction={() => download(unprinted.length ? unprinted : free)}
              >
                <Icon name="download" size={18} />
                {unprinted.length ? `Download PDF (${unprinted.length})` : `Print again (${free.length})`}
              </Button>
            </div>
          </div>
        )}
      </div>

      <Sheet open={!!linking} title={linking ? `Link spare ${linking.number} (${linking.shortCode})` : ''} onClose={() => setLinking(null)}>
        {linking && (
          <LinkSpare
            spare={linking}
            path={path}
            canAdd={can('roster.edit')}
            onDone={async (name) => {
              setLinking(null);
              toast(`Spare ${linking.number} is now ${name}’s lanyard`);
              await load();
            }}
          />
        )}
      </Sheet>
    </>
  );
}

function MakeSpares({ path, onMade }: { path: string; onMade: () => Promise<void> }) {
  const toast = useToast();
  const [count, setCount] = useState('20');
  const [kind, setKind] = useState<'youth' | 'adult'>('youth');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const n = Number(count);
    if (!Number.isInteger(n) || n < 1 || n > 200) return setError('Enter a number from 1 to 200');
    setError(null);
    setBusy(true);
    try {
      await api(`${path}/spare-cards`, { body: { count: n, kind } });
      toast(`Made ${plural(n, `spare ${roleWord(kind)} card`)}`);
      await onMade();
    } catch (err) {
      setError(fail(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="spare-make" onSubmit={submit} noValidate aria-label="Make spare cards">
      <Field id="spare-count" label="How many" error={error ?? undefined}>
        <input className="input" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} />
      </Field>
      <div className="field">
        <span className="field-label">Printed as</span>
        <Segmented<'youth' | 'adult'>
          label="Printed as"
          value={kind}
          onChange={setKind}
          options={[
            { value: 'youth', label: 'Participant' },
            { value: 'adult', label: 'Leader' },
          ]}
        />
      </div>
      <div className="btn-row">
        <Button type="submit" busy={busy} busyLabel="Making…">
          Make spare cards
        </Button>
      </div>
    </form>
  );
}

/** Choose who gets this card: someone already on the camp, or someone new. */
function LinkSpare({ spare, path, canAdd, onDone }: { spare: Spare; path: string; canAdd: boolean; onDone: (name: string) => Promise<void> }) {
  const confirm = useConfirm();
  const [mode, setMode] = useState<'existing' | 'new'>(spare.linkedAt || !canAdd ? 'existing' : 'new');
  const [people, setPeople] = useState<Registration[] | null>(null);
  const [q, setQ] = useState('');
  const [person, setPerson] = useState<PersonForm>({ ...EMPTY_PERSON, kind: spare.kind });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ registrations: Registration[] }>(`${path}/registrations`)
      .then((r) => setPeople(r.registrations.filter((p) => p.status === 'active')))
      .catch((err) => setFailure(fail(err)));
  }, [path]);

  const link = async (registrationId: string) => api(`${path}/spare-cards/${spare.id}/link`, { body: { registrationId } });

  async function pick(p: Registration) {
    const name = `${p.firstName} ${p.lastName}`.trim();
    if (p.shortCode && p.shortCode !== spare.shortCode) {
      const ok = await confirm({
        title: `Give spare ${spare.number} to ${name}?`,
        body: <p>Their current lanyard ({p.shortCode}) will stop working. This card becomes their lanyard.</p>,
        confirm: 'Link card',
      });
      if (!ok) return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await link(p.id);
      await onDone(name);
    } catch (err) {
      setFailure(fail(err));
      setBusy(false);
    }
  }

  async function addAndLink(e: FormEvent) {
    e.preventDefault();
    const local: Record<string, string> = {};
    if (!person.firstName.trim()) local.firstName = 'Enter their first name';
    if (person.participantId.trim() && !/^[A-Za-z0-9-]{1,20}$/.test(person.participantId.trim())) local.participantId = 'Use letters, numbers and dashes only';
    setErrors(local);
    setFailure(null);
    if (Object.keys(local).length) return;
    setBusy(true);
    try {
      const { registrationId } = await api<{ registrationId: string }>(`${path}/registrations`, { body: personBody(person) });
      await link(registrationId);
      await onDone(`${person.firstName} ${person.lastName}`.trim());
    } catch (err) {
      if (err instanceof ApiFailure) setErrors(err.fieldErrors());
      setFailure(fail(err));
      setBusy(false);
    }
  }

  const list = (people ?? [])
    .filter((p) => (q.trim() ? matchesSearch(q, `${p.firstName} ${p.lastName}`, p.participantId) : true))
    .sort((a, b) => (q.trim() ? searchRank(q, `${a.firstName} ${a.lastName}`) - searchRank(q, `${b.firstName} ${b.lastName}`) : 0))
    .slice(0, 40);

  return (
    <>
      {failure && <Banner tone="error">{failure}</Banner>}
      {spare.person && (
        <p className="meta">
          It’s linked to {spare.person.name} now. Moving it leaves {spare.person.name} without a lanyard: issue them a new one from the Print tab.
        </p>
      )}
      {canAdd && !spare.linkedAt && (
        <Segmented<'existing' | 'new'>
          label="Who"
          value={mode}
          block
          onChange={setMode}
          options={[
            { value: 'new', label: 'Someone new' },
            { value: 'existing', label: 'Already on the camp' },
          ]}
        />
      )}
      {mode === 'new' ? (
        <form className="form" onSubmit={addAndLink} noValidate>
          <ErrorSummary
            errors={Object.entries(errors).map(([k, message]) => ({ id: k === 'firstName' ? 'pf-first' : k === 'lastName' ? 'pf-last' : 'pf-member', message }))}
          />
          <PersonFields value={person} onChange={setPerson} errors={errors} />
          {person.kind !== spare.kind && <p className="meta">This card is printed as a {roleWord(spare.kind)}.</p>}
          <div className="btn-row">
            <Button type="submit" kind="primary" busy={busy} busyLabel="Adding…">
              Add and link card
            </Button>
          </div>
        </form>
      ) : (
        <>
          {/* eslint-disable-next-line jsx-a11y/no-autofocus -- the sheet opens because they tapped Link */}
          <SearchField id="spare-person-q" label="Name or participant ID" value={q} onChange={setQ} autoFocus />
          {!people ? (
            <Loading what="people" />
          ) : list.length === 0 ? (
            <p className="meta">{q.trim() ? `No one matches “${q}”.` : 'No one on the camp yet.'}</p>
          ) : (
            <ul className="list">
              {list.map((p) => {
                const current = spare.person?.registrationId === p.id;
                return (
                  <li key={p.id}>
                    <button type="button" className="row row-button" disabled={busy || current} onClick={() => void pick(p)}>
                      <span className="row-main">
                        <span className="row-title">
                          {p.firstName} {p.lastName}
                        </span>
                        <span className="row-meta">
                          {p.kind === 'adult' ? 'Leader' : 'Participant'} · {p.participantId}
                          {p.shortCode ? ` · lanyard ${p.shortCode}` : ' · no lanyard'}
                        </span>
                      </span>
                      {current && <Badge tone="success">Has this card</Badge>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </>
  );
}
