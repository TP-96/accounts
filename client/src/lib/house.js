// Which house this device is looking at. Kept per device, so your phone can be on one house
// while your laptop is on another. The server double-checks you belong to it.
const KEY = 'hearth-house';
let current = null;
try {
  current = Number(localStorage.getItem(KEY)) || null;
} catch {
  /* storage blocked */
}

// A link from an alert email names its house (?house=12): open that house, not whichever one this device last showed.
// The server only honours it if you belong to that house.
try {
  const url = new URL(window.location.href);
  const fromLink = Number(url.searchParams.get('house'));
  if (fromLink) {
    current = fromLink;
    localStorage.setItem(KEY, String(current));
    url.searchParams.delete('house');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }
} catch {
  /* not in a browser, or storage blocked */
}

export const getHouse = () => current;

export function setHouse(id) {
  current = id ? Number(id) : null;
  try {
    if (current) localStorage.setItem(KEY, String(current));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage blocked */
  }
}
