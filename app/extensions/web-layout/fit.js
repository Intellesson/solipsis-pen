// What lies inside what on a page, and refitting a page to another width. No
// DOM (test/web-layout.mjs). An element is { x, y, w, h, kind: 'box' | 'text' |
// 'picture' | 'group', children?, pin?, size? (type's) }, bottom first, places
// from the page's top left.

const EDGE = 1;
export const inside = (a, b) => a.x >= b.x - EDGE && a.y >= b.y - EDGE && a.x + a.w <= b.x + b.w + EDGE && a.y + a.h <= b.y + b.h + EDGE;

// Puts each element into the smallest thing beneath it that holds it. Gives
// those in nothing; the rest are in children, in their order. loose: what lies
// mostly on something is in it too, though it sticks out (for refitting; in a
// built page it would be painted with it). float: something just put there, which
// takes in nothing that was there already.
export function nest(list, loose = false) {
  const holds = (el, k) => inside(el, k) || (loose && k.kind === 'box' && k.w * k.h > el.w * el.h && over(el, k, 'x', 'w') > 0 && over(el, k, 'y', 'h') > 0 && over(el, k, 'x', 'w') * over(el, k, 'y', 'h') > 0.5 * el.w * el.h);
  const roots = [];
  for (const el of list) el.children ||= [];
  list.forEach((el, i) => {
    let home = null;
    for (const k of list.slice(0, i)) if (k.kind !== 'text' && k.kind !== 'group' && !k.leaf && !(k.float && !el.float) && holds(el, k) && (!home || k.w * k.h <= home.w * home.h)) home = k;
    el.parent = home;
    (home ? home.children : roots).push(el);
  });
  return roots;
}

// Which side of what it is in an element keeps to: 'left', 'center', 'right'
// or 'stretch' (both).
export function pinOf(el, room) {
  if (el.pin) return el.pin;
  const l = el.x - room.x, r = room.x + room.w - el.x - el.w;
  if (el.w >= room.w * 0.9) return 'stretch';
  if (Math.abs(l - r) <= Math.max(4, room.w * 0.04)) return el.w > room.w * 0.55 && el.kind !== 'picture' ? 'stretch' : 'center';
  return l < r ? 'left' : 'right';
}

// Whether something that stays while the page scrolls keeps to the bottom of
// the screen rather than the top.
export const onFoot = (el, screen) => el.y + el.h / 2 > screen / 2 && el.y < screen;

// Large type gets smaller on a narrow page, though less than the page does.
export const typeSize = (size, s) => (s >= 1 || size <= 20 ? size : Math.round(20 + (size - 20) * Math.max(0.45, s)));

const boxOf = (els) => {
  const x = Math.min(...els.map((e) => e.x)), y = Math.min(...els.map((e) => e.y));
  return { x, y, w: Math.max(...els.map((e) => e.x + e.w)) - x, h: Math.max(...els.map((e) => e.y + e.h)) - y };
};
// Puts together what meets, one way or another.
function clusters(items, meets) {
  const out = [];
  for (const it of items) {
    const hit = out.filter((c) => c.some((k) => meets(k, it)));
    out.push([...hit.flat(), it]);
    for (const c of hit) out.splice(out.indexOf(c), 1);
  }
  return out;
}
const over = (a, b, from, size) => Math.min(a[from] + a[size], b[from] + b[size]) - Math.max(a[from], b[from]);

// Things lying across others, which the rest is laid out without: those in the
// way of most, sooner than those that line up with others like them, sooner
// those on top. Type set close may touch.
function floating(els) {
  const lies = (a, b) => { const x = over(a, b, 'x', 'w'), y = over(a, b, 'y', 'h'); return x > 1 && y > 1 && (a.kind !== 'text' || b.kind !== 'text' || x * y > 0.25 * Math.min(a.w * a.h, b.w * b.h)); };
  const like = (a, b) => a !== b && a.kind === b.kind && Math.abs(a.w - b.w) < 2 && (Math.abs(a.y - b.y) < 2 || Math.abs(a.x - b.x) < 2);
  let rest = els.filter((el) => !el.float);
  for (;;) {
    let worst = null, most = 0;
    rest.forEach((el, i) => {
      const n = rest.filter((k) => k !== el && lies(el, k)).length, score = n && n * 10 - (rest.some((k) => like(el, k)) ? 5 : 0) + i / rest.length;
      if (n && (!worst || score > most)) { worst = el; most = score; }
    });
    if (!worst) return els.filter((el) => !rest.includes(el));
    rest = rest.filter((el) => el !== worst);
  }
}

const CARD = 220, SIDE = 16;

// Refits elements (roots, from nest()) from a page from wide to one to wide:
// each gets to: { x, y, w, h, size? }. measure(el, w, size) gives { w, h } of
// type set that wide at that size. screens: how tall the screen was and is;
// what stays while the page scrolls (fixed) keeps its place on the screen and
// takes no room on the page. Gives the bottom of it all.
export function refit(roots, from, to, measure, screens = null) {
  const s = to / from;
  const edge = (m) => (s < 1 && m > 0 ? Math.min(m, Math.max(Math.min(m, SIDE), m * s)) : m);
  const down = (g) => (s < 1 && g > 24 ? Math.max(24, g * Math.max(s, 0.5)) : g);

  function one(el, x, y, w) {
    if (el.kind === 'text') {
      const size = typeSize(el.size, s), m = measure(el, w, size);
      el.to = { x, y, w: Math.min(w, m.w), h: m.h, size };
    } else if (el.kind === 'picture' && !el.children?.length) {
      el.to = { x, y, w, h: el.h * (el.w ? w / el.w : 1) };
    } else if (el.children?.length) {
      const pad = el.y + el.h - Math.max(...el.children.map((c) => c.y + c.h));
      const low = inner(el.children, el, { x, y, w });
      // What didn't stick out at the foot doesn't start to.
      const least = pad < 0 ? Math.max(0, ...el.children.filter((c) => c.y + c.h <= el.y + el.h).map((c) => c.to.y + c.to.h - y + Math.min(24, el.y + el.h - c.y - c.h))) : 0;
      el.to = { x, y, w, h: Math.max(1, least, low - y + (pad > 0 ? Math.min(pad, Math.max(down(pad), pad * 0.6)) : pad)) };
    } else {
      const even = el.w > 0 && el.h / el.w > 0.8 && el.h / el.w < 1.25;
      el.to = { x, y, w, h: even && w < el.w ? el.h * (w / el.w) : el.h };
    }
    return el.to;
  }
  // A few that lie over each other keep how they lie. Gives the height.
  function block(b, x, y, w) {
    if (b.column) return inner(b.els, b, { x, y, w }) - y;
    if (b.els.length === 1) return one(b.els[0], x, y, w).h;
    const k = Math.min(1, w / b.w);
    let low = y;
    for (const el of b.els) { const t = one(el, x + (el.x - b.x) * k, y + (el.y - b.y) * k, el.w * k); low = Math.max(low, t.y + t.h); }
    return low - y;
  }
  // Type narrower than the room it was given goes back to its side.
  function side(b, pin, x, w) {
    const el = b.els[0];
    if (b.els.length > 1 || el.kind !== 'text' || el.to.w >= w - 0.01) return;
    el.to.x = pin === 'right' ? x + w - el.to.w : pin === 'center' ? x + (w - el.to.w) / 2 : x;
  }

  function inner(children, P, Q) {
    const loose = floating(children), flow = children.filter((el) => !loose.includes(el));
    let low = rowsOf(flow, P, Q);
    const last = Math.max(P.y, ...flow.map((el) => el.y + el.h));
    for (const el of loose) {
      // It goes with what it lies on most, at the same place on it.
      const on = flow.map((k) => [Math.max(0, over(el, k, 'x', 'w')) * Math.max(0, over(el, k, 'y', 'h')), k]).sort((a, b) => b[0] - a[0])[0];
      const a = on?.[0] > 0 ? on[1] : { x: P.x, w: P.w, y: el.y, h: el.h, to: { x: Q.x, w: Q.w, y: low + down(Math.max(0, el.y - last)), h: el.h } };
      const k = Math.min(1, a.w ? a.to.w / a.w : 1, Math.max(1, Q.w - 2 * SIDE) / el.w), t = one(el, 0, 0, Math.max(1, el.w * (el.w > 0.9 * P.w ? Q.w / P.w : on?.[0] > 0 ? k : Math.min(1, Math.max(1, Q.w - 2 * SIDE) / el.w))));
      const at = (from, size) => a.to[from] + (a[size] ? (el[from] + el[size] / 2 - a[from]) / a[size] : 0.5) * a.to[size] - t[size] / 2;
      let x = at('x', 'w');
      if (el.x >= P.x - 1 && el.x + el.w <= P.x + P.w + 1) x = Math.max(Q.x, Math.min(Q.x + Q.w - t.w, x));
      move(el, x, on?.[0] > 0 ? at('y', 'h') : a.to.y);
      if (el.y + el.h > last) low = Math.max(low, el.to.y + el.to.h);
    }
    return low;
  }
  const move = (el, dx, dy) => { el.to.x += dx; el.to.y += dy; for (const c of el.children || []) move(c, dx, dy); };

  function rowsOf(children, P, Q) {
    const blocks = clusters(children, (a, b) => over(a, b, 'x', 'w') > 1 && over(a, b, 'y', 'h') > 1).map((els) => ({ els, ...boxOf(els) }));
    const rows = clusters(blocks, (a, b) => over(a, b, 'y', 'h') > 0.4 * Math.min(a.h, b.h) || (Math.min(a.h, b.h) < 0.5 && over(a, b, 'y', 'h') > 0))
      .map((list) => ({ list: list.sort((a, b) => a.x - b.x), ...boxOf(list) })).sort((a, b) => a.y - b.y);
    let y = Q.y, last = P.y;
    const above = [];
    for (const row of rows) {
      let top = row.y - last;
      // Rows that reach past each other side by side go one under another
      // here: as far apart as what stands over what.
      if (top < 0 && above.length) top = Math.max(0, Math.min(SIDE, ...row.list.flatMap((b) => above.filter((a) => over(a, b, 'x', 'w') > 1).map((a) => b.y - a.y - a.h))));
      y += down(top);
      last = Math.max(last, row.y + row.h);
      above.push(...row.list);
      y += line(row, P, Q, y);
    }
    return y;
  }

  // Things one under another beside something taller are a column of it.
  function columns(list) {
    const cols = clusters(list, (a, b) => over(a, b, 'x', 'w') > 1);
    if (cols.length < 2 || cols.length === list.length) return list;
    return cols.map((c) => (c.length < 2 ? c[0] : { column: true, els: c.flatMap((b) => b.els), ...boxOf(c) })).sort((a, b) => a.x - b.x);
  }

  // One row of blocks at y. Gives how tall it came out.
  function line(row, P, Q, y) {
    const list = columns(row.list), l = row.x - P.x, r = P.x + P.w - row.x - row.w, ml = edge(l), mr = edge(r);
    // Content held to the middle of a wide page keeps its width on a wider one.
    const held = s > 1 && l > 0.08 * P.w && r > 0.08 * P.w && Math.abs(l - r) < 0.04 * P.w;
    if (list.length === 1) {
      const b = list[0], pin = pinOf(b.els.length === 1 ? b.els[0] : { ...b, kind: 'group' }, P);
      let w, x;
      if (pin === 'stretch' && !held) { w = Q.w - ml - mr; x = Q.x + ml; }
      else if (pin === 'center' || held) { w = Math.min(b.w, Q.w - 2 * Math.max(0, Math.min(SIDE, l, r))); x = Q.x + (Q.w - w) / 2 + (held ? 0 : ((l - r) / 2) * Math.min(1, s)); }
      else {
        // A wide margin gives way before the thing does.
        const give = (m) => (b.w > Q.w - 2 * m ? Math.min(m, Math.max(2.5 * SIDE, (Q.w - b.w) / 2)) : m), m = give(pin === 'right' ? mr : ml);
        w = Math.min(b.w, Q.w - m - Math.max(0, Math.min(ml, mr, m)));
        x = pin === 'right' ? Q.x + Q.w - m - w : Q.x + m;
      }
      const h = block(b, x, y, Math.max(1, w));
      side(b, pin, x, w);
      return h;
    }
    const n = list.length, room = held ? row.w : Q.w - ml - mr, left = held ? Q.x + (Q.w - room) / 2 : Q.x + ml;
    const gaps = list.slice(1).map((b, i) => b.x - list[i].x - list[i].w), gap = Math.max(0, gaps.reduce((a, b) => a + b, 0) / gaps.length);
    const wide = list.map((b) => b.w), sum = wide.reduce((a, b) => a + b, 0), tall = Math.max(...list.map((b) => b.h));
    // Blocks set side by side at xs, ws wide, keeping how they lined up.
    const abreast = (part, xs, ws, at) => {
      const hs = part.map((b, i) => block(b, xs[i], at, ws[i])), h = Math.max(...hs), was = Math.max(...part.map((b) => b.h));
      part.forEach((b, i) => {
        const middle = Math.abs(b.y + b.h / 2 - row.y - row.h / 2) < 2, foot = Math.abs(b.y + b.h - row.y - row.h) < 1 && b.y - row.y > 2;
        // Cards as tall as each other stay so.
        if (part.length > 1 && Math.abs(b.h - was) < 1 && b.els.length === 1 && b.els[0].kind === 'box') b.els[0].to.h = h;
        else shift(b, middle ? (h - hs[i]) / 2 : foot ? h - hs[i] : Math.min(b.y - row.y, h - hs[i]));
      });
      return h;
    };
    // A strip of small things: a menu, a header, a row of buttons.
    if (tall <= 90 && !(wide.every((w) => w > CARD))) {
      const big = Math.max(...gaps), cut = gaps.indexOf(big), rest = gaps.filter((_, i) => i !== cut);
      const split = big > 0.15 * P.w || (rest.length && big > 2.5 * Math.max(...rest, 8));
      if (sum + (n - 1) * Math.min(gap, SIDE) <= room) {
        const tight = Math.min(1, (room - sum) / Math.max(1, gaps.reduce((a, b) => a + b, 0)));
        const xs = [];
        const gapOf = (i) => (split && i === cut ? 0 : gaps[i] * (split ? Math.min(1, (room - sum) / Math.max(1, rest.reduce((a, b) => a + b, 0) + SIDE)) : Math.min(1, tight)));
        let x = left;
        const total = sum + gaps.reduce((a, _, i) => a + gapOf(i), 0);
        if (!split) {
          const pin = pinOf({ ...row, kind: 'group' }, P);
          x = pin === 'right' ? left + room - total : pin === 'center' || pin === 'stretch' ? left + (room - total) / 2 : left;
        }
        list.forEach((b, i) => { xs.push(x); x += b.w + (i < n - 1 ? gapOf(i) + (split && i === cut ? room - total : 0) : 0); });
        return abreast(list, xs, wide, y);
      }
      // Too many for one line: as many to a line as fit.
      const g = Math.min(gap, SIDE), pin = pinOf({ ...row, kind: 'group' }, P);
      let at = y, part = [], used = 0;
      const put = () => {
        let x = left + (pin === 'center' || pin === 'stretch' ? (room - used) / 2 : pin === 'right' ? room - used : 0);
        const xs = part.map((b) => { const p = x; x += Math.min(b.w, room) + g; return p; });
        at += abreast(part, xs, part.map((b) => Math.min(b.w, room)), at) + g;
        part = []; used = 0;
      };
      for (const b of list) {
        const w = Math.min(b.w, room);
        // A menu goes under the name beside it whole.
        if (part.length && (used + g + w > room || (split && b === list[cut + 1]))) put();
        used += (part.length ? g : 0) + w;
        part.push(b);
      }
      put();
      return at - g - y;
    }
    // Columns alike: fewer to a line as the page narrows.
    if (Math.max(...wide) / Math.min(...wide) < 1.25) {
      const least = Math.min(CARD, Math.min(...wide));
      let per = Math.max(1, Math.min(n, Math.floor((room + gap) / (least + gap))));
      while (per > 1 && per < n && n % per) per--;
      const g = per < n ? Math.min(gap, 24) : s < 1 ? Math.min(gap, room * 0.06) : gap, w = (room - (per - 1) * g) / per;
      let at = y;
      for (let i = 0; i < n; i += per) {
        const part = list.slice(i, i + per);
        // All in one line still: each its share, as drawn.
        const ws = part.map((b) => (per === n ? (b.w * (room - (n - 1) * g)) / sum : w));
        at += abreast(part, ws.map((_, k) => left + ws.slice(0, k).reduce((q, v) => q + v + g, 0)), ws, at) + (per < n ? Math.max(g, SIDE) : 0);
      }
      return at - (per < n ? Math.max(g, SIDE) : 0) - y;
    }
    // Different things side by side: narrower together, or one under another.
    if (s <= 1 && sum + (n - 1) * SIDE <= room) {
      // They still fit as they are: only the spaces between them give.
      const spaces = gaps.reduce((a, b) => a + Math.max(0, b), 0), give = spaces > 0 ? Math.min(1, (room - sum) / spaces) : 1;
      let x = left;
      const xs = list.map((b, i) => { const p = x; x += b.w + Math.max(0, gaps[i] ?? 0) * give; return p; });
      return abreast(list, xs, wide, y);
    }
    const g = Math.min(gap, Math.max(SIDE, gap * s)), k = (room - (n - 1) * g) / sum;
    if (list.every((b) => b.w * k >= Math.min(b.w, 240))) {
      let x = left;
      const xs = list.map((b) => { const p = x; x += b.w * k + g; return p; });
      return abreast(list, xs, list.map((b) => b.w * k), y);
    }
    let at = y;
    for (const b of list) at += block(b, left, at, b.w > (b.els[0].kind === 'box' && !b.column ? Math.max(room, 0.3 * P.w) : room * 0.6) || b.els[0].kind === 'text' ? room : b.w) + Math.max(SIDE, Math.min(gap, 32));
    return at - Math.max(SIDE, Math.min(gap, 32)) - y;
  }
  const shift = (b, dy) => { if (dy) for (const el of b.els) lower(el, dy); };
  const lower = (el, dy) => { el.to.y += dy; for (const c of el.children || []) lower(c, dy); };

  // Whole pixels, but for type set on one line and a picture's height, which
  // follow from their own shape.
  const whole = (el) => {
    const t = el.to, x = Math.round(t.x), y = Math.round(t.y);
    if (el.kind === 'text') { if (t.w < el.w - 0.01 || el.frame) t.w = Math.ceil(t.w - 0.01); }
    else { t.w = Math.round(t.x + t.w) - x; t.h = el.kind === 'picture' && !el.children?.length ? (el.w ? (el.h * t.w) / el.w : t.h) : Math.round(t.y + t.h) - y; }
    t.x = x; t.y = y;
    (el.children || []).forEach(whole);
  };
  if (!roots.length) return 0;
  const page = { x: 0, y: 0, w: from }, now = { x: 0, y: 0, w: to }, still = screens ? roots.filter((el) => el.fixed) : [];
  let low = inner(roots.filter((el) => !still.includes(el)), page, now);
  for (const el of still) {
    const [was, is] = screens, h = line({ list: [{ els: [el], ...boxOf([el]) }], ...boxOf([el]) }, page, now, 0), foot = onFoot(el, was);
    lower(el, Math.max(0, foot ? is - (was - el.y - el.h) - h : Math.min(el.y, is - h)));
    low = Math.max(low, el.to.y + el.to.h);
  }
  roots.forEach(whole);
  return low;
}
