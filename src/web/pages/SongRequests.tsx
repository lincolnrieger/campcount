import { useState } from 'react';
import { ApiFailure, api } from '../api';
import { usePolling } from '../usePolling';
import { useApi } from '../useApi';
import { Badge, EmptyState, FilterChips, Icon, IconButton, LoadError, Loading, PageHeader, SkeletonRows, Toggle, plural, useConfirm, useRemembered, useToast } from '../ui';
import { useEvent } from './EventLayout';

interface SongRequest {
  id: string;
  title: string;
  artist: string;
  at: string;
  played: boolean;
  registrationId: string;
  name: string;
  kind: 'youth' | 'adult';
}

const fail = (err: unknown) => (err instanceof ApiFailure ? err.message : 'No connection. Check your signal and try again.');

function stamp(iso: string, tz: string) {
  return new Date(iso).toLocaleString('en-AU', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: '2-digit' });
}

/**
 * Programme › Song requests: everything people have asked for, and the
 * switch that shows or hides the Songs tab on everyone's camp page.
 * Turning requests off keeps this list.
 */
export function SongRequests() {
  const { event } = useEvent();
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, loading, reload } = useApi<{ open: boolean; requests: SongRequest[] }>(`/events/${event.id}/songs`);
  const [filter, setFilter] = useRemembered<'waiting' | 'played' | 'all'>(`songs:${event.id}:filter`, 'waiting');
  const [switching, setSwitching] = useState(false);
  // New requests come in while the music is on.
  usePolling(reload, 30_000);
  const running = event.status === 'draft' || event.status === 'open';

  async function setOpen(open: boolean) {
    setSwitching(true);
    try {
      await api(`/events/${event.id}/songs/settings`, { method: 'PUT', body: { open } });
      await reload();
      toast(open ? 'Taking song requests. The Songs tab is on everyone’s page.' : 'Song requests off. The Songs tab is hidden; this list stays.');
    } catch (err) {
      toast(fail(err), { tone: 'error' });
    } finally {
      setSwitching(false);
    }
  }

  async function setPlayed(r: SongRequest, played: boolean) {
    try {
      await api(`/events/${event.id}/songs/${r.id}/played`, { body: { played } });
      await reload();
    } catch (err) {
      toast(fail(err), { tone: 'error' });
    }
  }

  async function remove(r: SongRequest) {
    const ok = await confirm({ title: 'Take this request off?', body: <p>“{r.title}” from {r.name} will be removed from the list.</p>, confirm: 'Take off', danger: true });
    if (!ok) return;
    try {
      await api(`/events/${event.id}/songs/${r.id}`, { method: 'DELETE' });
      await reload();
      toast('Request taken off');
    } catch (err) {
      toast(fail(err), { tone: 'error' });
    }
  }

  const all = data?.requests ?? [];
  const waiting = all.filter((r) => !r.played);
  const played = all.filter((r) => r.played);
  const shown = filter === 'waiting' ? waiting : filter === 'played' ? [...played].reverse() : [...all].reverse();
  // How many times each song was asked for, so popular ones stand out.
  const songKey = (r: SongRequest) => `${r.title.trim().toLowerCase()}|${r.artist.trim().toLowerCase()}`;
  const asks = new Map<string, number>();
  for (const r of waiting) asks.set(songKey(r), (asks.get(songKey(r)) ?? 0) + 1);

  let body;
  if (loading && !data)
    body = (
      <Loading what="song requests">
        <SkeletonRows rows={4} />
      </Loading>
    );
  else if (error) body = <LoadError error={error} onRetry={reload} what="song requests" />;
  else if (all.length === 0)
    body = (
      <EmptyState title="No song requests yet">
        {data?.open ? 'Requests people send from the Songs tab on their camp page show up here.' : 'Turn on song requests to add a Songs tab to everyone’s camp page.'}
      </EmptyState>
    );
  else
    body = (
      <>
        <FilterChips
          label="Show"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'waiting', label: 'Waiting', count: waiting.length },
            { value: 'played', label: 'Played', count: played.length },
            { value: 'all', label: 'All', count: all.length },
          ]}
        />
        {shown.length === 0 ? (
          <p className="meta">{filter === 'waiting' ? 'Nothing waiting. Every request has been played.' : 'Nothing here yet.'}</p>
        ) : (
          <ul className="list">
            {shown.map((r) => {
              const n = asks.get(songKey(r)) ?? 0;
              return (
                <li key={r.id} className={r.played ? 'row is-muted' : 'row'}>
                  <span className="row-main">
                    <span className="row-title">
                      {r.title}
                      {r.artist && <span className="meta"> · {r.artist}</span>}
                    </span>
                    <span className="row-meta">
                      {r.name} · {stamp(r.at, event.timezone)}
                    </span>
                  </span>
                  {!r.played && n > 1 && <Badge tone="info">Asked {n} times</Badge>}
                  <span className="row-side">
                    <IconButton label={r.played ? `Mark ${r.title} as not played` : `Mark ${r.title} as played`} onClick={() => void setPlayed(r, !r.played)}>
                      <Icon name={r.played ? 'undo' : 'check'} />
                    </IconButton>
                    <IconButton label={`Take ${r.title} off`} onClick={() => void remove(r)}>
                      <Icon name="trash" />
                    </IconButton>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </>
    );

  return (
    <>
      <PageHeader
        title="Song requests"
        summary={all.length ? `${plural(waiting.length, 'song')} waiting` : undefined}
        help="People ask for songs from the Songs tab on their camp page (their lanyard link). Turning requests off hides that tab; this list stays."
      />
      <div className="panel panel-pad songs-switch">
        <Toggle
          checked={data?.open ?? false}
          disabled={!data || switching || !running}
          onChange={(v) => void setOpen(v)}
          label="Taking song requests"
          hint={
            !running
              ? 'The event is closed, so the Songs tab is hidden.'
              : data?.open
                ? 'The Songs tab is showing on participants’ and leaders’ camp pages.'
                : 'Off: the Songs tab is hidden from participants and leaders.'
          }
        />
      </div>
      {body}
    </>
  );
}
