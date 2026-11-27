// A faster drop-in for makefun-diff 1.0.0.
//
// run(input) returns exactly make.fun's own patch of { old, new } (the
// "makefun-diff/1" format): lines cut after every "\n", the common prefix
// kept, then the common suffix of what is left, and between them Myers's
// greedy search that keeps, on each diagonal, the path reaching furthest
// into the old text, preferring a deletion when a deletion and an insertion
// reach the same point, never moving past either text's end, pruning no edge
// diagonal, and following every run of equal lines as far as it goes; the
// first path to reach both ends is the script. The patch then lists each
// change run (deletions before insertions) with up to 3 kept lines before
// and after it, two runs at most 6 kept lines apart sharing a hunk, and a
// line that ends its text with no newline written with one and followed by
// a "%" line. Identical texts are the header line alone.
//
// How this is faster than the reference: lines are interned to small
// integers (one Map lookup per line, comparisons then a single integer
// compare), and the search runs on flat Int32Arrays — one row of furthest
// reaches per edit count, kept for backtracking — with no object allocated
// per search step. The search is also banded: a cheap greedy pass first
// walks the two texts and prices a real edit script between them, an upper
// bound UB on the true distance D, and the search then only visits the
// diagonals a shortest path can use, |k - (n-m)| <= UB - d at step d — a
// band that always holds the reference's own path, so the script it finds
// is the reference's, step for step: the same diagonals, the same
// tie-break, the same first finish. A band that ever ran dry would fall
// back to the unbanded search, so the answer never depends on the bound.

// The op of a kept, a deleted and an inserted line, as the patch writes them.
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** Split a text into its lines and intern each line to a small integer id. */
function internLines(text, map, ids, starts, ends) {
  let s = 0;
  const len = text.length;
  while (s < len) {
    const nl = text.indexOf('\n', s);
    const e = nl === -1 ? len : nl + 1;
    const key = text.slice(s, e);
    let id = map.get(key);
    if (id === undefined) {
      id = map.size;
      map.set(key, id);
    }
    ids.push(id);
    starts.push(s);
    ends.push(e);
    s = e;
  }
}

/**
 * The cost of a greedy edit script from a into b (both Int32Array views of
 * interned line ids), an upper bound on their true edit distance: walk both
 * texts together; on a mismatch, take the nearest resync whose following
 * lines match, swap two adjacent lines when they are exchanged, or replace
 * one line by another. Every step is a real edit, so the total is the cost
 * of a real script and never below the true distance. Infinity when the
 * walk's work budget runs out (the caller then searches unbanded).
 */
function greedyUpperBound(a, b) {
  const n = a.length;
  const m = b.length;
  const W = 128;
  const L = 2;
  let budget = 20_000_000;
  let i = 0;
  let j = 0;
  let cost = 0;
  const runLen = (i0, j0) => {
    let t = 0;
    while (i0 + t < n && j0 + t < m && a[i0 + t] === b[j0 + t]) t++;
    return t;
  };
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    // Two adjacent lines exchanged: a delete and an insert, not two replaces.
    if (i + 1 < n && j + 1 < m && a[i + 1] === b[j] && a[i] === b[j + 1]) {
      cost += 2;
      i += 2;
      j += 2;
      continue;
    }
    let found = null;
    for (let s = 1; s <= W && found === null; s++) {
      for (let di = 0; di <= s; di++) {
        if (--budget < 0) return Infinity;
        const dj = s - di;
        const ii = i + di;
        const jj = j + dj;
        if (ii >= n || jj >= m) continue;
        if (a[ii] === b[jj]) {
          const rl = runLen(ii, jj);
          if (rl >= L || ii + rl >= n || jj + rl >= m) {
            found = di * 1_000_000 + dj;
            break;
          }
        }
      }
    }
    if (found !== null) {
      const di = Math.floor(found / 1_000_000);
      const dj = found % 1_000_000;
      cost += di + dj;
      i += di;
      j += dj;
    } else {
      cost += 2;
      i++;
      j++;
    }
  }
  cost += n - i + (m - j);
  return cost;
}

/**
 * The edit runs of a (the old lines) into b (the new lines), both Int32Array
 * views of interned line ids: [{ kind, count }] in order, the reference's
 * script, or null when the band for ub ran dry (the caller retries
 * unbanded). kind is KEEP, DELETE or INSERT.
 *
 * The search is Myers's greedy one, run over the band of diagonals a
 * shortest path can use: at step d only k with |k - (n-m)| <= ub - d.
 * Only the finishing diagonal n-m can reach both ends, so only it is
 * checked for it. ub = Infinity searches every diagonal, as the reference
 * does. The rows are kept for backtracking: row d holds the furthest
 * old-lines-consumed count on each diagonal of its band, or -1 where no
 * path of d edits reaches that diagonal, with a -1 sentinel at each end so
 * a source just outside the band reads as no path.
 */
function editRuns(a, b, ub) {
  const n = a.length;
  const m = b.length;
  // Only the diagonal kStar = n - m can reach both ends.
  const kStar = n - m;
  // The band at step d: [bandLo(d), bandHi(d)], both of d's parity.
  const bandLo = (d) => {
    let lo = Math.max(-d, kStar - (ub - d));
    if ((lo - d) % 2 !== 0) lo++;
    return lo;
  };
  const bandHi = (d) => Math.min(d, kStar + (ub - d));
  // Row d's band, and the padded indexes of step d's two sources in row d-1
  // (a diagonal k's deletion source is k-1, its insertion source k+1).
  const rows = [];
  const los = [];

  let D = -1;
  let kFinal = 0;
  // d = 0: the snake from the first lines; k = 0 must sit in the band.
  const lo0 = bandLo(0);
  if (lo0 !== 0) return null;
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[x] === b[y]) {
    x++;
    y++;
  }
  const row0 = new Int32Array(3);
  row0.fill(-1);
  row0[1] = x;
  rows[0] = row0;
  los[0] = 0;
  if (x === n && y === m) {
    D = 0;
    kFinal = 0;
  } else {
    outer: for (let d = 1; d <= n + m; d++) {
      const lo = bandLo(d);
      const hi = bandHi(d);
      if (lo > hi) return null;
      const prev = rows[d - 1];
      const loPrev = los[d - 1];
      // lo - loPrev is odd, so both offsets below are whole numbers.
      const delOff = (lo - loPrev - 1) / 2;
      const insOff = (lo - loPrev + 1) / 2;
      const count = (hi - lo) / 2 + 1;
      const cur = new Int32Array(count + 2);
      cur.fill(-1);
      rows[d] = cur;
      los[d] = lo;
      // Padded write index 1 + w for the w-th diagonal of the band; its
      // deletion source sits at 1 + w + delOff of the previous row, its
      // insertion source at 1 + w + insOff (a sentinel when just outside).
      let w = 1;
      for (let k = lo; k <= hi; k += 2, w++) {
        let xDel = -1;
        let xIns = -1;
        if (k > -d) {
          const px = prev[w + delOff];
          if (px !== -1 && px < n) xDel = px + 1;
        }
        if (k < d) {
          const px = prev[w + insOff];
          if (px !== -1 && px - (k + 1) < m) xIns = px;
        }
        if (xDel === -1 && xIns === -1) continue;
        // The deletion when both reach the same point into the old text.
        const xNew = xDel !== -1 && (xIns === -1 || xDel >= xIns) ? xDel : xIns;
        // The snake: every run of lines equal in both, as far as it goes.
        // A read past a text's end is undefined, never equal to a line id,
        // so the one bound on xx is enough.
        let xx = xNew;
        let yy = xNew - k;
        while (xx < n && a[xx] === b[yy]) {
          xx++;
          yy++;
        }
        cur[w] = xx;
        if (k === kStar && xx === n) {
          D = d;
          kFinal = k;
          break outer;
        }
      }
    }
  }
  if (D === -1) return null;

  // Backtrack the first path to reach both ends. The choice at each step
  // is recomputed from the same rows the forward search wrote, so it is
  // the choice the forward search made.
  const rev = [];
  const pushRev = (kind, count) => {
    const last = rev[rev.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else rev.push({ kind, count });
  };
  let k = kFinal;
  for (let d = D; d >= 1; d--) {
    const prev = rows[d - 1];
    const loPrev = los[d - 1];
    const X = rows[d][1 + (k - los[d]) / 2];
    const delOff = (los[d] - loPrev - 1) / 2;
    const insOff = (los[d] - loPrev + 1) / 2;
    const w = 1 + (k - los[d]) / 2;
    let xDel = -1;
    let xIns = -1;
    if (k > -d) {
      const px = prev[w + delOff];
      if (px !== -1 && px < n) xDel = px + 1;
    }
    if (k < d) {
      const px = prev[w + insOff];
      if (px !== -1 && px - (k + 1) < m) xIns = px;
    }
    let moveX;
    let prevK;
    let kind;
    if (xDel !== -1 && (xIns === -1 || xDel >= xIns)) {
      moveX = xDel;
      prevK = k - 1;
      kind = DELETE;
    } else {
      moveX = xIns;
      prevK = k + 1;
      kind = INSERT;
    }
    const snake = X - moveX;
    if (snake > 0) pushRev(KEEP, snake);
    pushRev(kind, 1);
    k = prevK;
  }
  const firstSnake = rows[0][1];
  if (firstSnake > 0) pushRev(KEEP, firstSnake);
  rev.reverse();
  return rev;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.charCodeAt(line.length - 1) === 10 ? op + line : op + line + '\n%\n';
}

/** make.fun's own patch of input.old into input.new. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;

  // The texts' lines, interned to ids shared across both texts.
  const map = new Map();
  const aIds = [];
  const aStarts = [];
  const aEnds = [];
  const bIds = [];
  const bStarts = [];
  const bEnds = [];
  internLines(oldText, map, aIds, aStarts, aEnds);
  internLines(newText, map, bIds, bStarts, bEnds);
  const A = Int32Array.from(aIds);
  const B = Int32Array.from(bIds);
  const n = A.length;
  const m = B.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;
  const midA = A.subarray(prefix, n - suffix);
  const midB = B.subarray(prefix, m - suffix);
  // A greedy script's cost bounds the search's band; a band that ran dry,
  // or a bound below the net length difference, retries unbanded.
  let ub = greedyUpperBound(midA, midB);
  if (!Number.isFinite(ub) || ub < Math.abs(midA.length - midB.length)) ub = Infinity;
  let mid = editRuns(midA, midB, ub);
  if (mid === null) mid = editRuns(midA, midB, Infinity);
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  for (const r of mid) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  if (suffix > 0) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === KEEP) last.count += suffix;
    else runs.push({ kind: KEEP, count: suffix });
  }

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * 3 kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * 3) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', oldText.slice(aStarts[at], aEnds[at])));
      for (let i = 0; i < c.dels; i++) out.push(written('-', oldText.slice(aStarts[c.o + i], aEnds[c.o + i])));
      for (let i = 0; i < c.ins; i++) out.push(written('+', newText.slice(bStarts[c.p + i], bEnds[c.p + i])));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', oldText.slice(aStarts[at], aEnds[at])));
  }
  return out.join('');
}
