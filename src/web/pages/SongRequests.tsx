import { useState } from 'react';
import { ApiFailure, api } from '../api';
import { usePolling } from '../usePolling';
import { useApi } from '../useApi';
import { Badge, Button, EmptyState, FilterChips, Icon, IconButton, LoadError, Loading, PageHeader, SkeletonRows, Toggle, plural, useConfirm, useRemembered, useToast } from '../ui';
import { useEvent } from './EventLayout';

export interface SongRequest {
  id: string;
  title: string;
  artist: string;
  at: string;
  played: boolean;
  name: string;
  kind: 'youth' | 'adult';
}

export const songFail = (err: unknown) => (err instanceof ApiFailure ? err.message : 'No connection. Check your signal and try again.');

function stamp(iso: string, tz: string) {
  return new Date(iso).toLocaleString('en-AU', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: '2-digit' });
}

/**
 * Programme › Song requests: everything people have asked for, the switch
 * that shows or hides the Songs tab on everyone's camp page, and a link for
 * the DJ. Turning requests off keeps this list.
 */
export function SongRequests() {
  const { event } = useEvent();
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, loading, reload } = useApi<{ open: boolean; djCode: string | null; requests: SongRequest[] }>(`/events/${event.id}/songs`);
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
      toast(songFail(err), { tone: 'error' });
    } finally {
      setSwitching(false);
    }
  }

  async function djLink(on: boolean) {
    if (data?.djCode) {
      const ok = await confirm(
        on
          ? { title: 'Make a new DJ link?', body: <p>The link you already gave out stops working.</p>, confirm: 'Make new link', danger: true }
          : { title: 'Turn off the DJ link?', body: <p>The link stops working. You can make a new one any time.</p>, confirm: 'Turn off', danger: true },
      );
      if (!ok) return;
    }
    try {
      await api(`/events/${event.id}/songs/dj-link`, { body: { on } });
      await reload();
      toast(on ? 'DJ link ready' : 'DJ link turned off');
    } catch (err) {
      toast(songFail(err), { tone: 'error' });
    }
  }

  const all = data?.requests ?? [];
  const waiting = all.filter((r) => !r.played).length;
  const link = data?.djCode ? `${window.location.origin}/dj/${data.djCode}` : null;

  let body;
  if (loading && !data)
    body = (
      <Loading what="song requests">
        <SkeletonRows rows={4} />
      </Loading>
    );
  else if (error) body = <LoadError error={error} onRetry={reload} what="song requests" />;
  else
    body = (
      <SongList
        requests={all}
        timezone={event.timezone}
        filterKey={`songs:${event.id}:filter`}
        empty={data?.open ? 'Requests people send from the Songs tab on their camp page show up here.' : 'Turn on song requests to add a Songs tab to everyone’s camp page.'}
        onPlayed={(r, played) => api(`/events/${event.id}/songs/${r.id}/played`, { body: { played } })}
        onRemove={(r) => api(`/events/${event.id}/songs/${r.id}`, { method: 'DELETE' })}
        reload={reload}
      />
    );

  return (
    <>
      <PageHeader
        title="Song requests"
        summary={all.length ? `${plural(waiting, 'song')} waiting` : undefined}
        help="People ask for songs from the Songs tab on their camp page (their lanyard link). Turning requests off hides that tab; this list stays."
      />
      <div className="panel panel-pad songs-switch stack">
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
        {data && running && (
          <div className="songs-dj">
            <div className="songs-dj-text">
              <strong>DJ link</strong>
              <span className="meta">
                {link ? 'Anyone with this link can see the requests and tick them off or take them off. No account needed.' : 'A link for the DJ to see and tick off requests, without an account.'}
              </span>
              {link && <code className="songs-dj-url">{link}</code>}
            </div>
            <div className="btn-row">
              {link ? (
                <>
                  <Button
                    small
                    kind="primary"
                    onAction={async () => {
                      await navigator.clipboard.writeText(link);
                      toast('DJ link copied');
                    }}
                  >
                    <Icon name="copy" size={18} /> Copy link
                  </Button>
                  <Button small onAction={() => djLink(true)}>
                    New link
                  </Button>
                  <Button small onAction={() => djLink(false)}>
                    Turn off
                  </Button>
                </>
              ) : (
                <Button small kind="primary" onAction={() => djLink(true)}>
                  Make DJ link
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
      {body}
    </>
  );
}

/** The list of requests with Waiting / Played / All, tick off and take off. Shared by the staff page and the DJ's link. */
export function SongList({
  requests,
  timezone,
  filterKey,
  empty,
  onPlayed,
  onRemove,
  reload,
}: {
  requests: SongRequest[];
  timezone: string;
  filterKey: string;
  empty: string;
  onPlayed: (r: SongRequest, played: boolean) => Promise<unknown>;
  onRemove: (r: SongRequest) => Promise<unknown>;
  reload: () => Promise<unknown>;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const [filter, setFilter] = useRemembered<'waiting' | 'played' | 'all'>(filterKey, 'waiting');

  async function setPlayed(r: SongRequest, played: boolean) {
    try {
      await onPlayed(r, played);
      await reload();
    } catch (err) {
      toast(songFail(err), { tone: 'error' });
    }
  }

  async function remove(r: SongRequest) {
    const ok = await confirm({ title: 'Take this request off?', body: <p>“{r.title}” from {r.name} will be removed from the list.</p>, confirm: 'Take off', danger: true });
    if (!ok) return;
    try {
      await onRemove(r);
      await reload();
      toast('Request taken off');
    } catch (err) {
      toast(songFail(err), { tone: 'error' });
    }
  }

  if (requests.length === 0) return <EmptyState title="No song requests yet">{empty}</EmptyState>;
  const waiting = requests.filter((r) => !r.played);
  const played = requests.filter((r) => r.played);
  const shown = filter === 'waiting' ? waiting : filter === 'played' ? [...played].reverse() : [...requests].reverse();
  // How many times each song was asked for, so popular ones stand out.
  const songKey = (r: SongRequest) => `${r.title.trim().toLowerCase()}|${r.artist.trim().toLowerCase()}`;
  const asks = new Map<string, number>();
  for (const r of waiting) asks.set(songKey(r), (asks.get(songKey(r)) ?? 0) + 1);

  return (
    <>
      <FilterChips
        label="Show"
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'waiting', label: 'Waiting', count: waiting.length },
          { value: 'played', label: 'Played', count: played.length },
          { value: 'all', label: 'All', count: requests.length },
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
                  <span className="row-title">{r.title}</span>
                  <span className="row-meta">{[r.artist, r.name, stamp(r.at, timezone)].filter(Boolean).join(' · ')}</span>
                  {!r.played && n > 1 && (
                    <span>
                      <Badge tone="info">Asked {n} times</Badge>
                    </span>
                  )}
                </span>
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
}
