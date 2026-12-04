import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { ApiFailure, api } from '../api';
import { useTitle } from '../shell';
import { usePolling } from '../usePolling';
import { Badge, plural } from '../ui';
import type { SongRequest } from './SongRequests';
import { SongList } from './SongRequests';

interface DjView {
  event: { name: string; timezone: string };
  open: boolean;
  requests: SongRequest[];
}

/**
 * The DJ's page, from a link the event team makes (Programme › Song
 * requests). No account: the link is the key. See the requests, tick them
 * off as played, take them off.
 */
export function DjSongs() {
  const { code } = useParams() as { code: string };
  const [data, setData] = useState<DjView | null>(null);
  const [missing, setMissing] = useState(false);
  useTitle('Song requests');

  const reload = useCallback(async () => {
    try {
      setData(await api<DjView>(`/public/songs/${code}`));
    } catch (err) {
      // Only a dead link ends the page; a dropped connection just waits for the next refresh.
      if (err instanceof ApiFailure && err.status === 404) setMissing(true);
    }
  }, [code]);
  useEffect(() => {
    void reload();
  }, [reload]);
  usePolling(reload, 15_000);

  if (missing)
    return (
      <main className="public" id="main">
        <div className="public-card">
          <h1>This link isn’t working</h1>
          <p className="meta">It may have been turned off or replaced with a new one. Ask the event team for the current DJ link.</p>
        </div>
      </main>
    );
  const waiting = data?.requests.filter((r) => !r.played).length ?? 0;
  return (
    <main className="dj-page" id="main">
      <header className="dj-head">
        <p className="meta">{data?.event.name ?? ''}</p>
        <h1>Song requests</h1>
        {data && (
          <p className="dj-sub">
            {plural(waiting, 'song')} waiting · <Badge tone={data.open ? 'success' : 'neutral'}>{data.open ? 'Taking requests' : 'Requests closed'}</Badge>
          </p>
        )}
      </header>
      {!data ? (
        <p className="meta">Loading…</p>
      ) : (
        <SongList
          requests={data.requests}
          timezone={data.event.timezone}
          filterKey={`dj:${code}:filter`}
          empty="Requests people send from their camp page show up here."
          onPlayed={(r, played) => api(`/public/songs/${code}/${r.id}/played`, { body: { played } })}
          onRemove={(r) => api(`/public/songs/${code}/${r.id}`, { method: 'DELETE' })}
          reload={reload}
        />
      )}
    </main>
  );
}
