// What an edit at one size means at another. No DOM (test/web-layout.mjs).
// Things are Maps by key of { x, y, w, h, size?, kind, home (a key or null) },
// places from the page's top left. Each gives a Map of those that change:
// key -> { x, y, w, h, size? }.

const differ = (a, b) => ['x', 'y', 'w', 'h'].some((k) => Math.abs(a[k] - b[k]) > 0.5) || Math.abs((a.size || 0) - (b.size || 0)) > 0.05;
const part = (a, b) => (b > 0 ? a / b : 1);

// To a narrower page. before and after: the edited page refitted to that
// width, as it was and as it is. Only the difference is carried, so what was
// placed by hand there stays so. said: type that only got other wording, which
// has it there already and keeps its own place.
export function narrower(before, after, there, said = new Set()) {
  const out = new Map();
  for (const [key, t] of there) {
    const a = before.get(key);
    let b = after.get(key);
    if (!a || !b) continue;
    if (said.has(key) && b.line !== false) b = { ...b, x: a.x, w: a.w, h: a.h };
    if (!differ(a, b)) continue;
    const size = t.size && a.size && b.size ? Math.round(t.size * part(b.size, a.size) * 100) / 100 : t.size;
    if (a.kind !== b.kind || b.kind !== t.kind) { out.set(key, { x: t.x + b.x + b.w / 2 - a.x - a.w / 2, y: t.y + b.y + b.h / 2 - a.y - a.h / 2, w: t.w, h: t.h, size }); continue; }
    const w = t.kind === 'picture' ? t.w * part(b.w, a.w) : Math.max(1, t.w + b.w - a.w), h = t.kind === 'picture' ? t.h * part(b.h, a.h) : Math.max(1, t.h + b.h - a.h);
    out.set(key, { x: t.x + b.x - a.x, y: t.y + b.y - a.y, w, h, size, line: b.line });
  }
  return out;
}

const mid = (b) => b.y + b.h / 2;
const alike = (a, b) => part(a.w, b.w) > 0.8 && part(a.w, b.w) < 1.25 && part(a.h, b.h) > 0.8 && part(a.h, b.h) < 1.25;
const across = (a, b) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1;

// To a wider page, where refitting can't tell: a column here may be a row
// there. before and after: the edited page itself. A thing goes as far as it
// went here, within what it is in; like things that changed places change
// places there; a gap that is only this size's (a row there) isn't carried.
export function wider(before, after, there, width, said = new Set()) {
  const out = new Map(), now = (key) => out.get(key) || there.get(key);
  const group = new Map();
  for (const key of there.keys()) {
    const a = before.get(key), b = after.get(key);
    if (!a || !b || said.has(key)) continue;
    const home = a.home === b.home && there.get(key).home === a.home ? a.home : null;
    if (!group.has(home)) group.set(home, []);
    group.get(home).push(key);
  }
  const place = (key, x, y, w, h, size) => { const v = { ...there.get(key), x, y, w, h, size }; if (differ(v, there.get(key))) out.set(key, v); };
  const from = (map, key, home) => { const e = map.get(key), h = home === null ? { x: 0, y: 0 } : map.get(home); return { x: e.x - h.x, y: e.y - h.y, w: e.w, h: e.h }; };
  const done = new Set();
  function walk(home) {
    if (done.has(home)) return;
    done.add(home);
    const keys = group.get(home) || [], base = home === null ? { x: 0, y: 0, w: width } : now(home);
    const A = new Map(keys.map((k) => [k, from(before, k, home)])), B = new Map(keys.map((k) => [k, from(after, k, home)])), T = new Map(keys.map((k) => [k, from(there, k, home)]));
    // Like things in another order than before.
    const slot = new Map();
    for (const k of keys) {
      if (slot.has(k) || before.get(k).kind === 'text' || Math.abs(mid(A.get(k)) - mid(B.get(k))) < 1) continue;
      const set = keys.filter((q) => alike(A.get(q), A.get(k)) && alike(T.get(q), T.get(k)) && before.get(q).kind === before.get(k).kind);
      const order = (M) => [...set].sort((p, q) => mid(M.get(p)) - mid(M.get(q)) || M.get(p).x - M.get(q).x), was = order(A), is = order(B);
      if (was.some((q, i) => q !== is[i])) is.forEach((q, i) => slot.set(q, T.get(was[i])));
    }
    for (const k of keys) {
      const a = A.get(k), b = B.get(k), t = T.get(k), e = there.get(k), s = before.get(k), n = after.get(k);
      const size = e.size && s.size && n.size ? Math.round(e.size * part(n.size, s.size) * 100) / 100 : e.size;
      const same = s.kind === n.kind && n.kind === e.kind, w = !same ? t.w : t.w * part(b.w, a.w), h = !same || (e.kind === 'text' && Math.abs(b.w - a.w) < 0.5) ? t.h : e.kind === 'picture' ? t.h * part(b.h, a.h) : Math.max(1, t.h + b.h - a.h);
      let x = t.x, y = t.y;
      const at = slot.get(k);
      if (at) ({ x, y } = at);
      else {
        // Stretched right across here says nothing of its place there.
        x += same ? b.x - a.x : b.x + b.w / 2 - a.x - a.w / 2;
        let dy = same ? b.y - a.y : mid(b) - mid(a);
        const over = keys.filter((q) => q !== k && A.get(q).y + A.get(q).h <= a.y + 1 && across(A.get(q), a)).sort((p, q) => A.get(q).y + A.get(q).h - A.get(p).y - A.get(p).h)[0];
        if (over && dy) {
          const o = T.get(over), gap = t.y - o.y - o.h, here = b.y - B.get(over).y - B.get(over).h;
          // Beside it there, not under it; or it closed up a gap there isn't.
          if (gap < -1 ? Math.abs(b.y - a.y - (B.get(over).y - A.get(over).y)) > 1 && Math.abs(B.get(over).y - A.get(over).y) < 1 && Math.abs(dy) > a.h / 2 : gap + dy < Math.min(gap, here) - 1) dy = 0;
        }
        y += dy;
        if (Math.abs(b.x - a.x) > 0.5 || Math.abs(b.w - a.w) > 0.5) x = Math.max(Math.min(0, t.x), Math.min(Math.max(base.w - w, t.x), x));
      }
      const wide = Math.min(w, Math.max(t.w, base.w));
      place(k, base.x + x, base.y + y, wide, e.kind === 'picture' && wide < w ? h * (wide / w) : h, size);
      walk(k);
    }
  }
  walk(null);
  return out;
}
