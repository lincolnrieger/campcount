import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Link } from 'react-router';
import { Icon } from './Icon';

export type MenuItem =
  | { label: string; to: string; danger?: false }
  | { label: string; onSelect: () => void; danger?: boolean };

/**
 * The ⋯ overflow menu for secondary actions. A disclosure (button plus a
 * list of ordinary links and buttons), so it works with every screen reader
 * without menu-role key handling. Escape or a click outside closes it and
 * returns focus to the ⋯ button. Destructive items are listed last, after
 * a divider.
 *
 * On phones the list must never open under the fixed bars at the bottom
 * (tab bar, the page's main button, save bars): taps there would land on the
 * bar instead. So it opens upwards when there's no room below, and failing
 * that sits pinned just above the bars.
 */
export function Menu({ label, items }: { label: string; items: (MenuItem | false | null | undefined)[] }) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ up: boolean; fixed?: CSSProperties }>({ up: false });
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = items.filter(Boolean) as MenuItem[];
  const safe = list.filter((i) => !i.danger);
  const danger = list.filter((i) => i.danger);

  useLayoutEffect(() => {
    if (!open) {
      setPlace({ up: false });
      return;
    }
    const listEl = root.current?.querySelector<HTMLElement>('.menu-list');
    if (!listEl || !root.current) return;
    const anchor = root.current.getBoundingClientRect();
    const listRect = listEl.getBoundingClientRect();
    const { above, below } = clearArea(root.current, listRect);
    const gap = 8;
    if (anchor.bottom + gap + listRect.height <= below) return;
    if (anchor.top - gap - listRect.height >= above) {
      setPlace({ up: true });
      return;
    }
    // No room either way (a short page, bars top and bottom): pin the list to
    // the screen, just above the bottom bars, and let it scroll if it must.
    const room = Math.max(below - above - gap * 2, 88);
    setPlace({
      up: false,
      fixed: {
        position: 'fixed',
        top: Math.max(above + gap, below - gap - Math.min(listRect.height, room)),
        bottom: 'auto',
        right: Math.max(window.innerWidth - anchor.right, gap),
        maxHeight: room,
        overflowY: 'auto',
      },
    });
  }, [open]);

  // A list pinned to the screen would come loose from its row: close it on scroll.
  useEffect(() => {
    if (!place.fixed) return;
    const onScroll = () => setOpen(false);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [place.fixed]);

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('.menu-list a, .menu-list button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      }
    };
    const onPointer = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onFocus = (e: FocusEvent) => {
      if (e.target instanceof Node && !root.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('focusin', onFocus);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('focusin', onFocus);
    };
  }, [open]);

  if (list.length === 0) return null;
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const render = (item: MenuItem) => (
    <li key={item.label}>
      {'to' in item ? (
        <Link to={item.to} onClick={() => setOpen(false)}>
          {item.label}
        </Link>
      ) : (
        <button
          type="button"
          className={item.danger ? 'is-danger' : undefined}
          onClick={() => {
            close();
            item.onSelect();
          }}
        >
          {item.label}
        </button>
      )}
    </li>
  );

  return (
    <div className="menu" ref={root}>
      <button ref={button} type="button" className="icon-btn" aria-expanded={open} aria-controls={id} aria-label={label} onClick={() => setOpen(!open)}>
        <Icon name="more" size={24} />
      </button>
      <ul id={id} className={place.up ? 'menu-list menu-up' : 'menu-list'} style={place.fixed} hidden={!open}>
        {safe.map(render)}
        {danger.length > 0 && safe.length > 0 && <li className="menu-divider" aria-hidden="true" />}
        {danger.map(render)}
      </ul>
    </div>
  );
}

/**
 * The part of the screen not covered by fixed or sticky bars (top bar, tab
 * bar, floating buttons), measured around the menu at `anchor`.
 */
function clearArea(anchor: HTMLElement, list: DOMRect): { above: number; below: number } {
  const vv = window.visualViewport;
  let above = vv ? vv.offsetTop : 0;
  let below = vv ? vv.offsetTop + vv.height : window.innerHeight;
  const a = anchor.getBoundingClientRect();
  const left = Math.min(a.left, list.left);
  const right = Math.max(a.right, list.right);
  for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
    if (el.contains(anchor) || anchor.contains(el) || el.closest('.toast-region')) continue;
    const style = getComputedStyle(el);
    if (style.position !== 'fixed' && style.position !== 'sticky') continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || r.right <= left || r.left >= right) continue;
    if (r.top >= a.bottom) below = Math.min(below, r.top);
    else if (r.bottom <= a.top) above = Math.max(above, r.bottom);
  }
  return { above, below };
}
