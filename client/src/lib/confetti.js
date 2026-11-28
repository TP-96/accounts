// A small burst of confetti for when you and a roommate are all square. No library: one canvas, removed when done.
import { api } from './api.js';

const COLOURS = ['#e4572e', '#f3a712', '#29bf12', '#3f88c5', '#a259ff', '#ff70a6'];

export function confetti() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

  const canvas = document.createElement('canvas');
  canvas.className = 'confetti';
  canvas.setAttribute('aria-hidden', 'true');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas.remove();
  ctx.scale(dpr, dpr);

  // Two cannons from the bottom corners, aimed up and inward.
  const count = w < 600 ? 90 : 150;
  const bits = Array.from({ length: count }, (_, i) => {
    const left = i % 2 === 0;
    const angle = (left ? -60 : -120) * (Math.PI / 180) + (Math.random() - 0.5) * 0.7;
    const speed = (h / 55) * (0.7 + Math.random() * 0.6);
    return {
      x: left ? 0 : w,
      y: h,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      size: 6 + Math.random() * 6,
      spin: Math.random() * Math.PI,
      spinV: (Math.random() - 0.5) * 0.3,
      colour: COLOURS[Math.floor(Math.random() * COLOURS.length)],
    };
  });

  const start = performance.now();
  const LIFE = 2600;
  const frame = (now) => {
    const t = now - start;
    ctx.clearRect(0, 0, w, h);
    ctx.globalAlpha = t > LIFE - 600 ? Math.max(0, (LIFE - t) / 600) : 1;
    for (const b of bits) {
      b.vy += 0.25; // gravity
      b.vx *= 0.99; // air
      b.vy *= 0.99;
      b.x += b.vx;
      b.y += b.vy;
      b.spin += b.spinV;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.spin);
      ctx.fillStyle = b.colour;
      ctx.fillRect(-b.size / 2, -b.size / 4, b.size, b.size / 2 * Math.abs(Math.cos(b.spin * 2)) + 1);
      ctx.restore();
    }
    if (t < LIFE) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}

/** After a payment, check the balance with that roommate and celebrate if it's now exactly $0. Returns true if it is. */
export async function celebrateIfSquare(otherUserId) {
  try {
    const bal = await api.get('/balances');
    const b = bal?.me?.people?.find((p) => p.user.id === otherUserId)?.balanceCents;
    if (b === 0) {
      confetti();
      return true;
    }
  } catch {
    /* a missed celebration isn't worth an error */
  }
  return false;
}
