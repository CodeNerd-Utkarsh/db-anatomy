import { useRef } from 'react';

const KEY_STEP = 16; // px moved per arrow-key press

/**
 * A draggable bar between two panels. It does not know about the panels:
 * it reports a new size through onChange and the parent applies it.
 *
 * Works with the mouse, touch and the keyboard (focus it, then use the arrow keys).
 *
 * @param {object} props
 * @param {'vertical' | 'horizontal'} props.orientation  vertical bar = resizes widths
 * @param {number} props.value     current size (px) of the panel this bar resizes
 * @param {number} props.min
 * @param {number} props.max
 * @param {(size: number) => void} props.onChange
 * @param {boolean} [props.reverse]  true when the panel is after the bar (dragging left/up grows it)
 * @param {string} props.label     accessible name, e.g. "Resize sidebar"
 */
export default function Splitter({ orientation, value, min, max, onChange, reverse = false, label }) {
  // useRef keeps drag info between events without re-rendering.
  const drag = useRef(null);
  const vertical = orientation === 'vertical';
  const clamp = (size) => Math.min(max, Math.max(min, size));

  function onPointerDown(event) {
    drag.current = { start: vertical ? event.clientX : event.clientY, startValue: value };
    // Keep receiving pointer events even if the pointer leaves the bar.
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event) {
    if (!drag.current) return;
    const delta = (vertical ? event.clientX : event.clientY) - drag.current.start;
    onChange(clamp(drag.current.startValue + (reverse ? -delta : delta)));
  }

  function onPointerUp() {
    drag.current = null;
  }

  function onKeyDown(event) {
    const grow = vertical ? 'ArrowRight' : 'ArrowDown';
    const shrink = vertical ? 'ArrowLeft' : 'ArrowUp';
    let step = 0;
    if (event.key === grow) step = KEY_STEP;
    if (event.key === shrink) step = -KEY_STEP;
    if (step === 0) return;
    event.preventDefault();
    onChange(clamp(value + (reverse ? -step : step)));
  }

  return (
    <div
      className={`splitter splitter-${orientation}`}
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onKeyDown={onKeyDown}
    />
  );
}
