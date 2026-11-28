/**
 * Small, quick motion effects. Everything here is skipped when the device asks for reduced motion,
 * so callers never need to check themselves.
 */
import { useEffect, useRef, useState } from 'react';
import { INK_COLORS } from '../components/ui.jsx';

export const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * A small burst of paper chips from a point (or the centre of an element), like a few slips flicked off a desk.
 * Uses the Web Animations API, so nothing runs on the main thread after it starts. Cleans up after itself.
 */
export function burst(at, { count = 18, spread = 1 } = {}) {
  if (reducedMotion() || typeof document === 'undefined') return;
  let x;
  let y;
  if (at instanceof Element) {
    const r = at.getBoundingClientRect();
    x = r.left + r.width / 2;
    y = r.top + r.height / 2;
  } else {
    ({ x, y } = at || { x: window.innerWidth / 2, y: window.innerHeight * 0.75 });
  }
  const up = y > window.innerHeight * 0.3;
  const layer = document.createElement('div');
  layer.className = 'fx-layer';
  layer.setAttribute('aria-hidden', 'true');
  document.body.appendChild(layer);
  const done = [];
  for (let i = 0; i < count; i++) {
    const chip = document.createElement('span');
    chip.className = 'fx-chip';
    chip.style.background = INK_COLORS[i % INK_COLORS.length];
    chip.style.left = `${x}px`;
    chip.style.top = `${y}px`;
    if (i % 3 === 0) chip.style.borderRadius = '50%';
    layer.appendChild(chip);
    // Fanned out away from the nearest screen edge (upward, or downward from a toast at the top on phones),
    // then falls a little.
    const angle = (up ? -Math.PI / 2 : Math.PI / 2) + (Math.random() - 0.5) * Math.PI * 1.1;
    const dist = (60 + Math.random() * 70) * spread;
    const dx = Math.cos(angle) * dist;
    const dy = Math.sin(angle) * dist;
    const spin = (Math.random() - 0.5) * 540;
    const a = chip.animate(
      [
        { transform: 'translate(-50%, -50%) scale(0.6) rotate(0deg)', opacity: 1 },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(1) rotate(${spin / 2}deg)`, opacity: 1, offset: 0.55 },
        { transform: `translate(calc(-50% + ${dx * 1.15}px), calc(-50% + ${dy + 40}px)) scale(0.9) rotate(${spin}deg)`, opacity: 0 },
      ],
      { duration: 700 + Math.random() * 250, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)', fill: 'forwards' }
    );
    done.push(a.finished.catch(() => {}));
  }
  Promise.all(done).then(() => layer.remove());
}

/**
 * Confetti falling from the top of the screen, for settling up to exactly $0 with someone.
 * About 1.6 seconds, fewer pieces on small screens, nothing at all with reduced motion.
 */
export function confetti() {
  if (reducedMotion() || typeof document === 'undefined') return;
  const W = window.innerWidth;
  const H = window.innerHeight;
  const count = W < 600 ? 46 : 80;
  const colors = [...INK_COLORS, '#f4de40', '#f4de40'];
  const layer = document.createElement('div');
  layer.className = 'fx-layer';
  layer.setAttribute('aria-hidden', 'true');
  document.body.appendChild(layer);
  const done = [];
  for (let i = 0; i < count; i++) {
    const c = document.createElement('span');
    c.className = 'fx-chip';
    c.style.background = colors[i % colors.length];
    c.style.left = `${Math.random() * W}px`;
    c.style.top = '-12px';
    if (i % 4 === 0) c.style.borderRadius = '50%';
    else if (i % 4 === 1) c.style.width = '4px';
    layer.appendChild(c);
    const fall = H * (0.55 + Math.random() * 0.45);
    const sway = (Math.random() - 0.5) * 120;
    const spin = (Math.random() < 0.5 ? -1 : 1) * (360 + Math.random() * 540);
    const a = c.animate(
      [
        { transform: 'translate(0, 0) rotate(0deg) rotateY(0deg)', opacity: 1 },
        { transform: `translate(${sway * 0.6}px, ${fall * 0.45}px) rotate(${spin * 0.45}deg) rotateY(180deg)`, opacity: 1, offset: 0.45 },
        { transform: `translate(${sway}px, ${fall}px) rotate(${spin}deg) rotateY(360deg)`, opacity: 0 },
      ],
      { duration: 1300 + Math.random() * 600, delay: Math.random() * 250, easing: 'cubic-bezier(0.3, 0.6, 0.5, 1)', fill: 'both' }
    );
    done.push(a.finished.catch(() => {}));
  }
  Promise.all(done).then(() => layer.remove());
}

/** Burst from the newest toast's mark once it is on screen (falls back to the given element). */
export function burstFromToast(fallback, opts) {
  if (reducedMotion()) return;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const marks = document.querySelectorAll('.toast-wrap .toast-mark');
      burst(marks[marks.length - 1] || fallback, opts);
    })
  );
}

/** Bills just added on this device, so lists can let them slide in once. */
const fresh = new Map();
export const markFresh = (id) => id != null && fresh.set(id, Date.now());
export const isFresh = (id) => {
  const t = fresh.get(id);
  if (!t) return false;
  if (Date.now() - t > 4000) {
    fresh.delete(id);
    return false;
  }
  return true;
};

/** Set when someone has just signed in, so the app can fade in once instead of snapping in. */
let entering = false;
export const markSignIn = () => {
  entering = true;
};
export const takeSignIn = () => {
  const e = entering;
  entering = false;
  return e;
};

/**
 * A number that rolls to its new value when it changes (not on first show), like a till.
 * Returns the value to display right now.
 */
export function useRolling(value, ms = 550) {
  const [shown, setShown] = useState(value);
  const now = useRef(value); // what's on screen, so a change mid-roll carries on from there
  useEffect(() => {
    const start = now.current;
    if (start === value) return undefined;
    // Crossing zero (you owe -> you're owed) would roll through amounts with the wrong label: just switch.
    if (reducedMotion() || start * value < 0) {
      now.current = value;
      setShown(value);
      return undefined;
    }
    let raf;
    const t0 = performance.now();
    const step = (t) => {
      const p = Math.min(1, (t - t0) / ms);
      const e = 1 - Math.pow(1 - p, 3);
      now.current = Math.round(start + (value - start) * e);
      setShown(now.current);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return shown;
}
