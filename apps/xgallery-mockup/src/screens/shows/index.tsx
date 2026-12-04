/**
 * Shows: Brett's scheduled live shows. On now (links to the live room), upcoming with a countdown and a 'Remind me'
 * toggle, and past shows. Brett (useOwner) also gets Schedule a show and Send invites, both framework dialogs.
 * Everything is local: reminders live in this browser, new shows and invites vanish on reload, nothing is sent.
 */
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Button, Chip, Container, Icon, Switch, TextField, useRuntime } from '../../axf/react';
import { dialogs } from '../../dialogs';
import { Avatar } from '../../look/Avatar';
import { useOwner } from '../../owner';
import { live, me, shows as sampleShows } from '../../sample';
import './shows.css';

export const meta = { id: 'shows', title: 'Shows', icon: 'layers', nav: true, order: 4 };

/** Dialog ids. */
const SCHEDULE_DIALOG = 'xg-shows-schedule';
const INVITE_DIALOG = 'xg-shows-invite';
/** localStorage key for the shows this browser asked to be reminded of. */
const REMIND_KEY = 'xg-shows-remind';
/** How long a show counts as on now after it starts. */
const SHOW_LENGTH_MS = 90 * 60_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const TITLE_MAX = 80;
const BLURB_MAX = 240;

interface ShowRow {
  id: string;
  title: string;
  /** start, ms since epoch */
  start: number;
  blurb: string;
  invited: number;
  /** links to the live room while on now */
  live?: boolean;
  /** scheduled in this visit (not sample content) */
  mine?: boolean;
}

type Phase = 'now' | 'upcoming' | 'past';

const count = (n: number) => n.toLocaleString();

const phaseOf = (s: ShowRow, now: number): Phase => (s.start > now ? 'upcoming' : now - s.start < SHOW_LENGTH_MS ? 'now' : 'past');

function when(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** "in 2d 4h", "in 3h 12m", "in 12m 05s", "starting now". */
function countdown(ms: number): string {
  if (ms <= 0) return 'Starting now';
  const d = Math.floor(ms / DAY);
  const h = Math.floor((ms % DAY) / HOUR);
  const m = Math.floor((ms % HOUR) / MINUTE);
  const s = Math.floor((ms % MINUTE) / 1000);
  if (d > 0) return `in ${d}d ${h}h`;
  if (h > 0) return `in ${h}h ${m}m`;
  return `in ${m}m ${String(s).padStart(2, '0')}s`;
}

/** "2 days ago", "5 hours ago". */
function ended(ms: number): string {
  const d = Math.floor(ms / DAY);
  if (d >= 1) return d === 1 ? 'yesterday' : `${d} days ago`;
  const h = Math.max(1, Math.floor(ms / HOUR));
  return h === 1 ? 'an hour ago' : `${h} hours ago`;
}

/**
 * The opening list. Sample upcoming shows keep their dates while any is still ahead (so they match the feed); once
 * the mockup is older than its sample, they move forward by whole weeks so the screen always has shows coming up.
 * The live show and the past shows are local to this screen and sit relative to the time the page opened.
 */
function initialShows(now: number): ShowRow[] {
  const sample = sampleShows.map((s) => ({ id: s.id, title: s.title, start: new Date(s.at).getTime(), blurb: s.blurb, invited: s.invited }));
  const last = Math.max(...sample.map((s) => s.start));
  const shift = last > now ? 0 : Math.ceil((now - last) / WEEK) * WEEK;
  const upcoming = sample.map((s) => ({ ...s, start: s.start + shift }));
  const onNow: ShowRow[] = live.on
    ? [{ id: 'show-live', title: live.title, start: now - 40 * MINUTE, blurb: 'Grading the coast set live. Come say hi in the chat.', invited: 412, live: true }]
    : [];
  const past: ShowRow[] = [
    { id: 'show-past-1', title: 'Gear talk: what is in the bag', start: now - 3 * DAY - 2 * HOUR, blurb: 'Every lens and light I travel with, and the ones I left at home.', invited: 268 },
    { id: 'show-past-2', title: 'Photo walk: old town at night', start: now - 10 * DAY - 5 * HOUR, blurb: 'A slow walk with the camera, answering questions on the way.', invited: 421 },
    { id: 'show-past-3', title: '10k thank-you stream', start: now - 24 * DAY - 1 * HOUR, blurb: 'A big thank you, a few stories and a lot of your questions.', invited: 1032 },
  ];
  return [...onNow, ...upcoming, ...past];
}

function storedReminders(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(REMIND_KEY) ?? '[]');
    return new Set(Array.isArray(raw) ? raw.map(String) : []);
  } catch {
    return new Set();
  }
}

function storeReminders(ids: Set<string>): void {
  try {
    localStorage.setItem(REMIND_KEY, JSON.stringify([...ids]));
  } catch {
    /* private mode: reminders last for this visit only */
  }
}

/** The current time, ticking every second while the screen is open. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

/* ---------------- Dialogs ---------------- */

/** The dialogs render outside the screen; the open screen listens here for what they save. */
const scheduleListeners = new Set<(show: ShowRow) => void>();
const inviteListeners = new Set<(id: string, added: number) => void>();

const two = (n: number) => String(n).padStart(2, '0');
const dateValue = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const timeValue = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}`;

function ScheduleForm({ close }: { close: () => void }) {
  const tomorrow = useMemo(() => {
    const d = new Date(Date.now() + DAY);
    d.setHours(19, 0, 0, 0);
    return d;
  }, []);
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(dateValue(tomorrow));
  const [time, setTime] = useState(timeValue(tomorrow));
  const [blurb, setBlurb] = useState('');
  const [tried, setTried] = useState(false);

  const start = new Date(`${date}T${time}`).getTime();
  const titleError = !title.trim() ? 'Give the show a title.' : undefined;
  const whenError = !date || !time || Number.isNaN(start) ? 'Pick a date and a time.' : start <= Date.now() ? 'Pick a time in the future.' : undefined;

  const save = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (titleError || whenError) return;
    const show: ShowRow = { id: `show-local-${Date.now()}`, title: title.trim().slice(0, TITLE_MAX), start, blurb: blurb.trim().slice(0, BLURB_MAX), invited: 0, mine: true };
    scheduleListeners.forEach((fn) => fn(show));
    close();
  };

  return (
    <form className="xg-shows__form" onSubmit={save} aria-label="Schedule a show">
      <TextField label="Title" value={title} onChange={(v) => setTitle(v.slice(0, TITLE_MAX))} placeholder="Sunday hangout" required autoFocus error={tried ? titleError : undefined} />
      <div className="xg-shows__form-when">
        <TextField label="Date" type="date" value={date} onChange={setDate} required error={tried ? whenError : undefined} />
        <TextField label="Time" type="time" value={time} onChange={setTime} required />
      </div>
      <TextField label="Blurb" value={blurb} onChange={(v) => setBlurb(v.slice(0, BLURB_MAX))} placeholder="What the show is about" rows={3} hint={`${blurb.length}/${BLURB_MAX}`} />
      <p className="fx-muted xg-shows__note">Mockup: the show is added to this list only, and goes away on reload.</p>
      <div className="xg-shows__form-actions" role="toolbar" aria-label="Schedule a show">
        <Button type="button" tone="ghost" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" tone="primary" icon="plus">
          Schedule
        </Button>
      </div>
    </form>
  );
}

/** Names or emails, one per line or comma separated. */
const parseInvitees = (text: string) => [...new Set(text.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean))];

function InviteForm({ id, title, close }: { id: string; title: string; close: () => void }) {
  const rt = useRuntime();
  const link = `${window.location.origin}${window.location.pathname}#/shows/${id}`;
  const [copied, setCopied] = useState(false);
  const [who, setWho] = useState('');
  const linkRef = useRef<HTMLDivElement>(null);
  const invitees = parseInvitees(who);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      // No clipboard (insecure origin, old browser): select the link so it can be copied by hand.
      const input = linkRef.current?.querySelector('input');
      input?.focus();
      input?.select();
      rt.toast('Select the link and copy it by hand.', 'info');
    }
  };

  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!invitees.length) return;
    inviteListeners.forEach((fn) => fn(id, invitees.length));
    rt.toast(`${invitees.length} ${invitees.length === 1 ? 'invite' : 'invites'} added to "${title}". Mockup: nothing was sent.`, 'success');
    close();
  };

  return (
    <form className="xg-shows__form" onSubmit={send} aria-label={`Send invites to ${title}`}>
      <div className="xg-shows__link" ref={linkRef}>
        <TextField className="xg-shows__link-field" label="Share link" value={link} onChange={() => undefined} mono />
        <Button type="button" icon={copied ? 'check' : 'copy'} onClick={copy}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <TextField label="Invite people" value={who} onChange={setWho} placeholder="Names or emails, one per line or comma separated" rows={3} hint={invitees.length ? `${invitees.length} ${invitees.length === 1 ? 'person' : 'people'}` : undefined} />
      <p className="fx-muted xg-shows__note">Mockup: nothing is sent. The invited count goes up on this screen only.</p>
      <div className="xg-shows__form-actions" role="toolbar" aria-label="Send invites">
        <Button type="button" tone="ghost" onClick={close}>
          Done
        </Button>
        <Button type="submit" tone="primary" icon="arrow-right" disabled={!invitees.length}>
          Send invites
        </Button>
      </div>
    </form>
  );
}

// The app's dialog map is read on every shell render, so the screen adds its dialogs when the module loads.
dialogs[SCHEDULE_DIALOG] = {
  title: 'Schedule a show',
  icon: 'clock',
  searchable: false,
  render: (_props, close) => <ScheduleForm close={close} />,
};
dialogs[INVITE_DIALOG] = {
  title: 'Send invites',
  icon: 'user',
  searchable: false,
  render: (props, close) => <InviteForm id={String(props.id ?? '')} title={String(props.title ?? '')} close={close} />,
};

/* ---------------- Screen ---------------- */

export default function ShowsScreen({ param }: { param?: string }) {
  const rt = useRuntime();
  const owner = useOwner();
  const now = useNow();
  const [list, setList] = useState<ShowRow[]>(() => initialShows(Date.now()));
  const [reminders, setReminders] = useState<Set<string>>(storedReminders);

  useEffect(() => {
    const onSchedule = (show: ShowRow) => setList((all) => [...all, show]);
    const onInvite = (id: string, added: number) => setList((all) => all.map((s) => (s.id === id ? { ...s, invited: s.invited + added } : s)));
    scheduleListeners.add(onSchedule);
    inviteListeners.add(onInvite);
    return () => {
      scheduleListeners.delete(onSchedule);
      inviteListeners.delete(onInvite);
    };
  }, []);

  // #/shows/<id> (a shared link): bring that show into view.
  useEffect(() => {
    if (!param) return;
    document.getElementById(`xg-show-${param}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [param]);

  const toggleRemind = (id: string, on: boolean) =>
    setReminders((old) => {
      const next = new Set(old);
      if (on) next.add(id);
      else next.delete(id);
      storeReminders(next);
      return next;
    });

  const onNow = list.filter((s) => phaseOf(s, now) === 'now').sort((a, b) => b.start - a.start);
  const upcoming = list.filter((s) => phaseOf(s, now) === 'upcoming').sort((a, b) => a.start - b.start);
  const past = list.filter((s) => phaseOf(s, now) === 'past').sort((a, b) => b.start - a.start);

  const invite = (s: ShowRow) => rt.openDialog(INVITE_DIALOG, { id: s.id, title: s.title });
  const card = (s: ShowRow, phase: Phase) => (
    <ShowCard
      key={s.id}
      show={s}
      phase={phase}
      now={now}
      focused={param === s.id}
      reminded={reminders.has(s.id)}
      onRemind={(on) => toggleRemind(s.id, on)}
      onInvite={owner ? () => invite(s) : undefined}
    />
  );

  return (
    <div className="xg-shows">
      <header className="xg-shows__head">
        <div className="xg-shows__head-text">
          <h1 className="xg-shows__title">Shows</h1>
          <p className="fx-muted xg-shows__sub">{owner ? 'Your live shows. Schedule one and invite your fans.' : `Live shows from ${me.name}. Set a reminder so you don't miss one.`}</p>
        </div>
        {owner && (
          <div className="xg-shows__toolbar" role="toolbar" aria-label="Show actions">
            <Button tone="primary" icon="plus" onClick={() => rt.openDialog(SCHEDULE_DIALOG)}>
              Schedule a show
            </Button>
          </div>
        )}
      </header>

      {onNow.length > 0 && (
        <section className="xg-shows__section" aria-labelledby="xg-shows-now">
          <h2 id="xg-shows-now" className="xg-shows__section-title">On now</h2>
          {onNow.map((s) => card(s, 'now'))}
        </section>
      )}

      <section className="xg-shows__section" aria-labelledby="xg-shows-upcoming">
        <h2 id="xg-shows-upcoming" className="xg-shows__section-title">
          Upcoming <Chip>{upcoming.length}</Chip>
        </h2>
        {upcoming.length ? upcoming.map((s) => card(s, 'upcoming')) : <p className="fx-muted xg-shows__empty">No shows scheduled yet.</p>}
      </section>

      {past.length > 0 && (
        <section className="xg-shows__section" aria-labelledby="xg-shows-past">
          <h2 id="xg-shows-past" className="xg-shows__section-title">
            Past <Chip>{past.length}</Chip>
          </h2>
          {past.map((s) => card(s, 'past'))}
        </section>
      )}
    </div>
  );
}

interface ShowCardProps {
  show: ShowRow;
  phase: Phase;
  now: number;
  focused: boolean;
  reminded: boolean;
  onRemind: (on: boolean) => void;
  /** owner only */
  onInvite?: () => void;
}

function ShowCard({ show, phase, now, focused, reminded, onRemind, onInvite }: ShowCardProps) {
  const status =
    phase === 'now' ? (
      <Chip tone="danger">
        <span className="xg-shows__dot" aria-hidden="true" /> Live now
      </Chip>
    ) : phase === 'upcoming' ? (
      <Chip tone="accent">
        <span className="xg-shows__countdown">{countdown(show.start - now)}</span>
      </Chip>
    ) : (
      <Chip>Ended {ended(now - show.start)}</Chip>
    );

  const title = <strong className="xg-shows__card-title">{show.title}</strong>;

  return (
    <div id={`xg-show-${show.id}`} className={`xg-shows__card xg-shows__card--${phase} ${focused ? 'is-focused' : ''}`}>
      <Container>
        <article className="xg-shows__card-body" aria-label={`${show.title}, ${when(show.start)}`}>
          <div className="xg-shows__card-top">
            <Avatar who="brett" size="md" live={phase === 'now'} label="" />
            <div className="xg-shows__card-text">
              {phase === 'now' && show.live ? (
                <a className="xg-shows__card-link" href="#/live" aria-label={`${show.title} is on now. Join the live room`}>
                  {title}
                </a>
              ) : (
                title
              )}
              <span className="xg-shows__when">
                <Icon name="clock" size={14} /> {when(show.start)}
              </span>
            </div>
            <div className="xg-shows__status">{status}</div>
          </div>

          {show.blurb && <p className="xg-shows__blurb">{show.blurb}</p>}

          <div className="xg-shows__card-foot" role="toolbar" aria-label={`${show.title} actions`}>
            <span className="fx-muted xg-shows__invited">
              <Icon name="user" size={14} /> {count(show.invited)} invited
            </span>
            {show.mine && <Chip tone="success">New</Chip>}
            <span className="xg-shows__spacer" />
            {phase === 'upcoming' && <Switch label="Remind me" checked={reminded} onChange={onRemind} />}
            {phase !== 'past' && onInvite && (
              <Button size="sm" tone="ghost" icon="user" onClick={onInvite}>
                Send invites
              </Button>
            )}
            {phase === 'now' && show.live && (
              <Button size="sm" tone="primary" icon="play" onClick={() => (window.location.hash = '#/live')}>
                Join
              </Button>
            )}
          </div>
        </article>
      </Container>
    </div>
  );
}
