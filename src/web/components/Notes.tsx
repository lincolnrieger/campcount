import { useState } from 'react';
import type { FormEvent } from 'react';
import { clockInZone, dayInZone, dayLabel, timeInZone, todayInZone, zonedIso } from '../../shared/time';
import { ApiFailure } from '../api';
import { Badge, Button, Choice, Field, Segmented } from '../ui';

export interface Note {
  id: string;
  registrationId: string;
  kind: 'pickup' | 'note';
  body: string;
  /** Early pickup: when they're being collected. */
  dueAt: string | null;
  /** When it was ticked off (picked up, hat returned); null while open. */
  doneAt: string | null;
  createdAt: string;
  by: string;
}

export interface NoteInput {
  kind: 'pickup' | 'note';
  body: string;
  dueAt: string | null;
}

export const NOTE_KIND: Record<Note['kind'], string> = { pickup: 'Early pickup', note: 'Note' };

/** "Sat 3:30 pm", or "3:30 pm" when it's today. */
export function whenLabel(iso: string, tz: string): string {
  const day = dayInZone(iso, tz);
  return day === todayInZone(tz) ? `Today ${timeInZone(iso, tz)}` : `${dayLabel(day)} ${timeInZone(iso, tz)}`;
}

/** The badge for a note: early pickup, and whether it's sorted. */
export function NoteBadges({ note }: { note: Note }) {
  return (
    <>
      {note.kind === 'pickup' && <Badge tone={note.doneAt ? 'neutral' : 'warning'}>{note.doneAt ? 'Picked up' : 'Early pickup'}</Badge>}
      {note.kind === 'note' && note.doneAt && <Badge>Sorted</Badge>}
    </>
  );
}

/** Add or change a note: an early pickup (with an optional time) or anything else. */
export function NoteForm({
  initial,
  editing = false,
  days,
  tz,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial?: Partial<NoteInput>;
  /** Changing a note: its type stays as it is. */
  editing?: boolean;
  days: string[];
  tz: string;
  submitLabel: string;
  onSubmit: (input: NoteInput) => Promise<void>;
  onCancel: () => void;
}) {
  const today = todayInZone(tz);
  const [kind, setKind] = useState<NoteInput['kind']>(initial?.kind ?? 'note');
  const [body, setBody] = useState(initial?.body ?? '');
  const [timed, setTimed] = useState(!!initial?.dueAt);
  const [day, setDay] = useState(initial?.dueAt ? dayInZone(initial.dueAt, tz) : days.includes(today) ? today : (days[0] ?? today));
  const [time, setTime] = useState(initial?.dueAt ? clockInZone(initial.dueAt, tz) : '15:00');
  const [errors, setErrors] = useState<{ body?: string; time?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);
  const dayOptions = days.includes(day) ? days : [...days, day].sort();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const next: typeof errors = {};
    if (!body.trim()) next.body = kind === 'pickup' ? 'Say who’s collecting them' : 'Write the note';
    else if (body.trim().length > 500) next.body = 'Keep it under 500 characters';
    if (kind === 'pickup' && timed && !/^\d{2}:\d{2}$/.test(time)) next.time = 'Enter the pickup time';
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    try {
      await onSubmit({ kind, body: body.trim(), dueAt: kind === 'pickup' && timed ? zonedIso(day, time, tz) : null });
    } catch (err) {
      setErrors({ form: err instanceof ApiFailure ? err.message : 'No connection. Check your signal and try again.' });
      setBusy(false);
    }
  }

  return (
    <form className="form" onSubmit={submit} noValidate>
      {!editing && (
        <Segmented<NoteInput['kind']>
          label="Type of note"
          value={kind}
          block
          onChange={setKind}
          options={[
            { value: 'note', label: 'Note' },
            { value: 'pickup', label: 'Early pickup' },
          ]}
        />
      )}
      <Field
        id="note-body"
        label={kind === 'pickup' ? 'Who’s collecting them' : 'Note'}
        hint={kind === 'pickup' ? 'For example: Mum (Sarah) picking up before dinner. Leaders who can see this person can read it.' : 'For example: Borrowed a hat from lost property. Leaders who can see this person can read it.'}
        error={errors.body}
      >
        {/* eslint-disable-next-line jsx-a11y/no-autofocus -- the sheet opens because they asked to write a note */}
        <textarea className="textarea" rows={3} maxLength={500} value={body} onChange={(e) => setBody(e.target.value)} autoFocus />
      </Field>
      {kind === 'pickup' && (
        <>
          <Choice label="Set a pickup time" checked={timed} onChange={(e) => setTimed(e.target.checked)} />
          {timed && (
            <>
              {dayOptions.length > 1 && (
                <Field id="note-day" label="Day">
                  <select className="select" value={day} onChange={(e) => setDay(e.target.value)}>
                    {dayOptions.map((d) => (
                      <option key={d} value={d}>
                        {dayLabel(d, 'long')}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              <Field id="note-time" label="Time" error={errors.time}>
                <input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
              </Field>
            </>
          )}
        </>
      )}
      {errors.form && <p className="field-error">{errors.form}</p>}
      <div className="btn-row">
        <Button type="submit" kind="primary" busy={busy} busyLabel="Saving…">
          {submitLabel}
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
