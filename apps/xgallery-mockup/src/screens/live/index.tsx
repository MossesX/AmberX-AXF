/**
 * Live: Brett's one room. A mock stream (animated placeholder, LIVE badge, show title), a viewer count that drifts and a
 * chat that keeps ticking with sample lines. Viewers are anonymous: each gets a random name on first entry and can pick
 * their own (kept in localStorage). Tips from the TipBar land in the chat as highlighted lines. Nothing is sent anywhere.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Chip, Icon, TextField, useRuntime } from '../../axf/react';
import { dialogs } from '../../dialogs';
import { Avatar } from '../../look/Avatar';
import { chat, live, livePoster, me, randomNames, type ChatLine, type Tip } from '../../sample';
import { TipBar } from '../../tips';
import './live.css';

export const meta = { id: 'live', title: 'Live', icon: 'play', nav: true, order: 3 };

/** localStorage key for the viewer's chat name. */
const NAME_KEY = 'xg-live-name';
/** Dialog id for "Your chat name". */
const NAME_DIALOG = 'xg-live-name';
/** Most lines the chat keeps; older ones scroll away for good. */
const CHAT_MAX = 150;
/** A sample line arrives every this-many milliseconds, give or take half. */
const TICK_MS = 4200;
/** The viewer count moves this often. */
const DRIFT_MS = 2500;
/** Longest a chosen name may be. */
const NAME_MAX = 24;

/** Extra sample chatter, mixed with the seeded `chat` lines so the room doesn't repeat itself too soon. */
const CHATTER = [
  'This is so relaxing',
  'Turn the contrast up a touch?',
  'Greetings from Toronto',
  'The blues are perfect',
  'How long did the shoot take?',
  'First time catching one live!',
  'Can we see the raw file?',
  'That crop is much better',
  'Love the vibe today',
  'Is this the Big Sur trip?',
];

interface Line extends ChatLine {
  key: number;
  /** the viewer's own line */
  mine?: boolean;
  /** a note from the room (welcome, name change), not a person */
  system?: boolean;
}

const pick = <T,>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)] as T;
const count = (n: number) => n.toLocaleString();
const money = (n: number) => n.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: n % 1 ? 2 : 0 });
const viaLabel = (via: Tip['via']) => (via === 'paypal' ? 'PayPal' : via === 'venmo' ? 'Venmo' : String(via));

function storedName(): string | null {
  try {
    const n = localStorage.getItem(NAME_KEY)?.trim();
    return n ? n.slice(0, NAME_MAX) : null;
  } catch {
    return null;
  }
}

function storeName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    /* private mode: the name lasts for this visit only */
  }
}

/** Listeners for a name saved in the dialog (the dialog renders outside the screen). */
const nameListeners = new Set<(name: string) => void>();

function NameForm({ current, close }: { current: string; close: () => void }) {
  const [value, setValue] = useState(current);
  const name = value.trim().slice(0, NAME_MAX);
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!name) return;
    storeName(name);
    nameListeners.forEach((fn) => fn(name));
    close();
  };
  return (
    <form className="xg-live__name-form" onSubmit={save}>
      <p className="fx-muted">No account needed. This name shows next to your chat lines and stays on this device.</p>
      <div className="xg-live__name-row">
        <Avatar who={name || current} size="md" label="" />
        <TextField
          className="xg-live__name-field"
          label="Chat name"
          value={value}
          onChange={setValue}
          placeholder="Pick a name"
          autoFocus
          error={value.trim().length > NAME_MAX ? `Up to ${NAME_MAX} characters` : undefined}
        />
      </div>
      <div className="xg-live__name-actions" role="toolbar" aria-label="Name actions">
        <Button type="button" tone="ghost" icon="shuffle" onClick={() => setValue(pick(randomNames.filter((n) => n !== value)))}>
          Random
        </Button>
        <Button type="submit" tone="primary" icon="check" disabled={!name}>
          Save
        </Button>
      </div>
    </form>
  );
}

// The app's dialog map is read on every shell render, so the screen adds its dialog when the module loads.
dialogs[NAME_DIALOG] = {
  title: 'Your chat name',
  icon: 'user',
  searchable: false,
  render: (props, close) => <NameForm current={String(props.current ?? '')} close={close} />,
};

export default function LiveScreen(_props: { param?: string }) {
  const rt = useRuntime();
  const keyRef = useRef(0);
  const nextKey = () => ++keyRef.current;

  // First entry: a random name, saved, and a welcome line saying how to change it.
  const [firstVisit] = useState(() => storedName() === null);
  const [name, setName] = useState(() => {
    const n = storedName() ?? pick(randomNames);
    storeName(n);
    return n;
  });

  const [lines, setLines] = useState<Line[]>(() => {
    const seeded: Line[] = chat.map((l) => ({ ...l, key: nextKey() }));
    if (firstVisit) seeded.push({ key: nextKey(), name: '', text: '', system: true });
    return seeded;
  });
  const [viewers, setViewers] = useState(live.viewers);

  const push = useCallback((line: Omit<Line, 'key'>) => {
    setLines((all) => [...all, { ...line, key: nextKey() }].slice(-CHAT_MAX));
  }, []);

  // A name saved in the dialog.
  useEffect(() => {
    const onName = (n: string) => {
      setName((old) => {
        if (old !== n) push({ name: n, text: `${old} is now ${n}`, system: true });
        return n;
      });
    };
    nameListeners.add(onName);
    return () => {
      nameListeners.delete(onName);
    };
  }, [push]);

  // The room keeps talking: a sample line every few seconds, now and then a sample tip.
  useEffect(() => {
    let timer = 0;
    const tick = () => {
      const roll = Math.random();
      const from = pick(randomNames);
      if (roll < 0.12) {
        const tipped = pick(chat.filter((l) => l.tip));
        push({ name: from, text: tipped?.text ?? 'Thanks for the stream', tip: tipped?.tip });
      } else if (roll < 0.55) {
        const l = pick(chat.filter((c) => !c.tip));
        push({ name: from, text: l.text });
      } else {
        push({ name: from, text: pick(CHATTER) });
      }
      timer = window.setTimeout(tick, TICK_MS * (0.5 + Math.random()));
    };
    timer = window.setTimeout(tick, TICK_MS * (0.5 + Math.random()));
    return () => window.clearTimeout(timer);
  }, [push]);

  // The viewer count drifts: small steps, mostly up, never far from the sample figure.
  useEffect(() => {
    const id = window.setInterval(() => {
      setViewers((v) => {
        const step = Math.round((Math.random() - 0.42) * 14);
        const floor = Math.round(live.viewers * 0.8);
        const ceil = Math.round(live.viewers * 1.4);
        return Math.min(ceil, Math.max(floor, v + step));
      });
    }, DRIFT_MS);
    return () => window.clearInterval(id);
  }, []);

  const rootRef = useRef<HTMLDivElement>(null);
  useFitChat(rootRef);

  const openName = () => rt.openDialog(NAME_DIALOG, { current: name });
  const say = (text: string) => push({ name, text, mine: true });
  const tip = (amount: number, via: Tip['via']) => push({ name, text: '', tip: { amount, via }, mine: true });

  return (
    <div className="xg-live" ref={rootRef}>
      <section className="xg-live__stage" aria-label={`${me.name} live: ${live.title}`}>
        <div className="xg-live__stream">
          <img className="xg-live__poster" src={livePoster} alt="" draggable={false} />
          <span className="xg-live__shine" aria-hidden="true" />
          <span className="xg-live__eq" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
            <i />
          </span>
          <div className="xg-live__overlay xg-live__overlay--top">
            <span className="xg-live__badge">
              <span className="xg-live__dot" aria-hidden="true" /> Live
            </span>
            <span className="xg-live__viewers" aria-live="off" title="Watching now">
              <Icon name="eye" size={14} /> {count(viewers)}
            </span>
          </div>
        </div>
        <header className="xg-live__host">
          <Avatar who="brett" size="md" live />
          <span className="xg-live__host-text">
            <strong className="xg-live__title">{live.title}</strong>
            <span className="fx-muted">
              {me.name} · {count(viewers)} watching
            </span>
          </span>
        </header>
      </section>

      <section className="xg-live__chat" aria-label="Live chat">
        <header className="xg-live__chat-head">
          <strong>Live chat</strong>
          <div className="xg-live__chat-tools" role="toolbar" aria-label="Chat name">
            <Button tone="quiet" size="sm" icon="edit" onClick={openName} title="Change the name you chat as">
              {name}
            </Button>
          </div>
        </header>
        <ChatList lines={lines} me={name} onRename={openName} />
        <Composer name={name} onSay={say} />
        <div className="xg-live__tips">
          <TipBar onTip={tip} />
        </div>
      </section>
    </div>
  );
}

/** The nearest ancestor that scrolls the page (the shell's main area), or the document. */
function scrollerOf(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.clientHeight < p.scrollHeight + 1) return p;
  }
  return document.scrollingElement as HTMLElement;
}

/**
 * The room is exactly as tall as the page area it sits in, so the composer and tip bar stay on screen and only the chat
 * lines scroll: the chat column's height on desktop, the whole stream-plus-chat stack on a phone. Written to
 * --xg-live-chat-h.
 */
function useFitChat(rootRef: { current: HTMLDivElement | null }) {
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const fit = () => {
      const scroller = scrollerOf(root);
      const isDoc = scroller === document.scrollingElement;
      const top = isDoc ? 0 : scroller.getBoundingClientRect().top;
      const height = isDoc ? window.innerHeight : scroller.clientHeight;
      const pad = root.getBoundingClientRect().top - top + scroller.scrollTop;
      // the bottom padding of every box between the room and the page area, at least as much as the room's top gap
      let padBottom = 0;
      for (let p = root.parentElement; p; p = p.parentElement) {
        padBottom += parseFloat(getComputedStyle(p).paddingBottom) || 0;
        if (p === scroller) break;
      }
      const bottom = Math.max(pad, padBottom);
      root.style.setProperty('--xg-live-chat-h', `${Math.max(height / 2, height - pad - bottom)}px`);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(document.documentElement);
    ro.observe(scrollerOf(root));
    window.addEventListener('resize', fit);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, [rootRef]);
}

function ChatList({ lines, me: viewer, onRename }: { lines: Line[]; me: string; onRename: () => void }) {
  const listRef = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);

  // Stay at the newest line unless the viewer scrolled up to read.
  const onScroll = () => {
    const el = listRef.current;
    if (!el) return;
    pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < el.clientHeight / 4;
  };
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [lines]);

  return (
    <ol className="xg-live__lines" ref={listRef} onScroll={onScroll} aria-live="polite" aria-relevant="additions">
      {lines.map((l) => {
        if (l.system) {
          return (
            <li key={l.key} className="xg-live__line xg-live__line--system">
              {l.text ? (
                <span className="fx-muted">{l.text}</span>
              ) : (
                <>
                  <span>
                    Welcome! You're chatting as <strong>{viewer}</strong>. No account needed.
                  </span>
                  <Button tone="ghost" size="sm" icon="edit" onClick={onRename}>
                    Pick a name
                  </Button>
                </>
              )}
            </li>
          );
        }
        const cls = ['xg-live__line', l.tip ? 'xg-live__line--tip' : '', l.mine ? 'xg-live__line--mine' : ''].filter(Boolean).join(' ');
        return (
          <li key={l.key} className={cls}>
            <Avatar who={l.name} size="sm" label="" />
            <span className="xg-live__line-text">
              <strong className="xg-live__line-name">{l.name}</strong>
              {l.mine && <span className="fx-muted"> (you)</span>}
              {l.tip && (
                <span className="xg-live__tip-chip">
                  <Chip tone="accent">
                    <Icon name="star" size={12} /> Tipped {money(l.tip.amount)} via {viaLabel(l.tip.via)}
                  </Chip>
                </span>
              )}
              {l.text && <span className="xg-live__line-body"> {l.text}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Composer({ name, onSay }: { name: string; onSay: (text: string) => void }) {
  const [draft, setDraft] = useState('');
  const send = (e: FormEvent) => {
    e.preventDefault();
    const t = draft.trim();
    if (!t) return;
    onSay(t);
    setDraft('');
  };
  return (
    <form className="xg-live__compose" onSubmit={send} aria-label="Send a chat message">
      <Avatar who={name} size="sm" label="" />
      <TextField className="xg-live__compose-field" label={`Chat as ${name}`} value={draft} onChange={setDraft} placeholder="Say something…" />
      <Button type="submit" tone="primary" size="sm" icon="arrow-right" disabled={!draft.trim()}>
        Send
      </Button>
    </form>
  );
}
