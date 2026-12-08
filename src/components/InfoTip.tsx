// Info "i" toggletip: a small trigger that shows a short explanation bubble.
//
// Built to WCAG 2.2 SC 1.4.13 Content on Hover or Focus (audit #24). The old
// pure-CSS ::after bubble vanished when the pointer moved onto it and could
// not be dismissed. This one:
//   - opens on pointer hover, keyboard focus, or a tap/click;
//   - is HOVERABLE: the pointer can move from the trigger onto the bubble (a
//     short close delay plus a bridge over the gap) without it disappearing;
//   - is DISMISSIBLE: Esc closes it without moving focus or the pointer;
//   - is PERSISTENT: it stays until hover/focus leaves, Esc, or an outside tap.
// The bubble stays in the DOM (hidden when closed) so the trigger's
// aria-describedby always resolves, and screen readers get the text as the
// trigger's description, after its short accessible name.
//
// The trigger keeps the `.info-i` badge styling and a `data-tip` attribute
// (e2e/requirements.spec.ts checks for it).
//
// Placement: the bubble is `position: fixed` and placed from the trigger's
// on-screen rect each time it opens (and on scroll/resize while open). That
// keeps it inside the window at any zoom level and lets it escape scrolling
// panels that would otherwise clip it. It prefers below the trigger, aligned
// to the trigger's start (or end) edge, slides sideways to stay on screen, and
// flips above when there's no room below.

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

export interface InfoTipProps {
  /** The explanation shown in the bubble and read as the description. */
  tip: string;
  /** Short accessible name for the trigger, e.g. "What is a subsector cap?". */
  label: string;
  /** Render the trigger as a link to this href (it still shows the tip). */
  href?: string;
  /** Extra classes for the trigger (e.g. "capped-info", "cap-info"). */
  className?: string;
  /** Which edge of the trigger the bubble aligns to. */
  align?: "start" | "end";
  style?: CSSProperties;
}

const CLOSE_DELAY_MS = 150;
/** Gap between trigger and bubble; matches the hover bridge in app.css. */
const GAP_PX = 6;
/** Minimum distance kept between the bubble and the window edge. */
const EDGE_PX = 8;

/** Place a fixed-position bubble next to its trigger, inside the viewport. */
function placeBubble(trigger: HTMLElement, bubble: HTMLElement, align: "start" | "end") {
  const t = trigger.getBoundingClientRect();
  const b = bubble.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;

  let left = align === "end" ? t.right - b.width : t.left;
  left = Math.min(left, vw - EDGE_PX - b.width);
  left = Math.max(left, EDGE_PX);

  let top = t.bottom + GAP_PX;
  let place = "below";
  const roomBelow = vh - EDGE_PX - t.bottom - GAP_PX;
  const roomAbove = t.top - GAP_PX - EDGE_PX;
  if (b.height > roomBelow && roomAbove > roomBelow) {
    top = Math.max(EDGE_PX, t.top - GAP_PX - b.height);
    place = "above";
  }

  bubble.style.left = `${Math.round(left)}px`;
  bubble.style.top = `${Math.round(top)}px`;
  bubble.dataset.place = place;
}

export function InfoTip({ tip, label, href, className = "", align = "start", style }: InfoTipProps) {
  const tipId = `infotip-${useId().replace(/:/g, "")}`;
  const wrapRef = useRef<HTMLSpanElement>(null);
  const bubbleRef = useRef<HTMLSpanElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pinned, setPinned] = useState(false); // opened by tap/click
  const [dismissed, setDismissed] = useState(false); // closed with Esc
  const open = (hover || focus || pinned) && !dismissed;

  // Esc dismisses without moving focus or requiring the pointer to move.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setDismissed(true);
      setPinned(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  // A tap/click-opened tip closes on any press outside it.
  useEffect(() => {
    if (!pinned) return;
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setPinned(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [pinned]);

  // Once hover and focus have both left, a dismissed tip can open again.
  useEffect(() => {
    if (!hover && !focus && !pinned) setDismissed(false);
  }, [hover, focus, pinned]);

  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  // Position before paint whenever it opens, and keep it attached to the
  // trigger while the page or any panel scrolls, or the window resizes/zooms.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const trigger = wrapRef.current?.querySelector<HTMLElement>(".info-i");
      if (trigger && bubbleRef.current) placeBubble(trigger, bubbleRef.current, align);
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open, align, tip]);

  const onEnter = () => {
    window.clearTimeout(closeTimer.current);
    setHover(true);
  };
  const onLeave = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setHover(false), CLOSE_DELAY_MS);
  };

  const triggerProps = {
    className: `info-i ${className}`.trim(),
    "data-tip": tip,
    "aria-label": label,
    "aria-describedby": tipId,
    onFocus: () => setFocus(true),
    onBlur: () => {
      setFocus(false);
      setPinned(false);
    },
    style,
  };

  return (
    <span
      ref={wrapRef}
      className={`info-tip info-tip--${align}`}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      {href ? (
        <a {...triggerProps} href={href}>
          i
        </a>
      ) : (
        <button
          {...triggerProps}
          type="button"
          onClick={() => {
            setDismissed(false);
            setPinned(true);
          }}
        >
          i
        </button>
      )}
      <span ref={bubbleRef} role="tooltip" id={tipId} className="info-tip-bubble" hidden={!open}>
        {tip}
      </span>
    </span>
  );
}
