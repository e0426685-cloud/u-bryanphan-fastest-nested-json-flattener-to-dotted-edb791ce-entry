// Fastest Nested JSON Flattener to Dotted CSV.
//
// Strategy: JSON.parse (native, fastest way in), then one walk over the
// parsed rows. A trie keyed by path segment resolves each leaf to a column
// id without rebuilding/hashing the full dotted name per leaf; the dotted
// name is materialised only the first time a column is seen, where a
// name->id table also makes a dotted key ("a.b") and the same nested path
// (a -> b) land on one column. Cells are CSV-escaped during the walk and
// stored as flat (id, cell) pairs; after sorting the column names with
// JavaScript's default string order, each row is emitted by dropping its
// cells into a reused array at their sorted positions and joining natively.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const NEEDS_QUOTE = /[",\n\r]/;

function esc(s) {
  if (!NEEDS_QUOTE.test(s)) return s;
  if (s.indexOf('"') === -1) return '"' + s + '"';
  return '"' + s.replace(/"/g, '""') + '"';
}

const inName = readdirSync('/input')[0];
const rows = JSON.parse(readFileSync('/input/' + inName, 'utf8'));

// Trie node: { d: null-prototype dict key -> node, id: column id or -1 }
const root = { d: Object.create(null), id: -1 };
const colIdByName = Object.create(null);
const colNames = [];
const path = []; // segments from the row root to the object being walked
const pairs = []; // flat [columnId, escapedCell, columnId, escapedCell, ...]
const rowStarts = []; // index into pairs where each row begins

function walk(obj, node) {
  for (const key in obj) {
    const v = obj[key];
    let child = node.d[key];
    if (child === undefined) {
      child = { d: Object.create(null), id: -1 };
      node.d[key] = child;
    }
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      path.push(key);
      walk(v, child);
      path.pop();
      continue;
    }
    let id = child.id;
    if (id === -1) {
      const name = path.length === 0 ? key : path.join('.') + '.' + key;
      id = colIdByName[name];
      if (id === undefined) {
        id = colNames.length;
        colNames.push(name);
        colIdByName[name] = id;
      }
      child.id = id;
    }
    let cell;
    if (v === null) cell = '';
    else if (typeof v === 'string') cell = esc(v);
    else if (typeof v === 'number') cell = '' + v;
    else if (typeof v === 'boolean') cell = v ? 'true' : 'false';
    else cell = esc(JSON.stringify(v)); // array
    pairs.push(id, cell);
  }
}

for (let i = 0; i < rows.length; i++) {
  rowStarts.push(pairs.length);
  walk(rows[i], root);
}
rowStarts.push(pairs.length);

// Default sort: UTF-16 code-unit order, exactly as specified.
const sortedNames = colNames.slice().sort();
const ncols = sortedNames.length;
const posOfId = new Array(ncols);
for (let i = 0; i < ncols; i++) posOfId[colIdByName[sortedNames[i]]] = i;

const header = sortedNames.map(esc).join(',');
const out = [header];
const avgCells = rows.length === 0 ? 0 : pairs.length / 2 / rows.length;
if (ncols > avgCells * 2) {
  // Wide, sparse table: sorting each row's few pairs (insertion sort, in
  // place) and filling the gaps with cached comma runs beats joining a
  // mostly-empty array of ncols slots per row.
  const commaCache = ['', ','];
  const emptyLine = ncols === 0 ? '' : ','.repeat(ncols - 1);
  for (let r = 0; r < rows.length; r++) {
    const start = rowStarts[r];
    const end = rowStarts[r + 1];
    if (start === end) {
      out.push(emptyLine);
      continue;
    }
    for (let i = start + 2; i < end; i += 2) {
      const id = pairs[i];
      const cell = pairs[i + 1];
      const p = posOfId[id];
      let j = i - 2;
      while (j >= start && posOfId[pairs[j]] > p) {
        pairs[j + 2] = pairs[j];
        pairs[j + 3] = pairs[j + 1];
        j -= 2;
      }
      pairs[j + 2] = id;
      pairs[j + 3] = cell;
    }
    let line = '';
    let cursor = 0;
    for (let i = start; i < end; i += 2) {
      const pos = posOfId[pairs[i]];
      const gap = i === start ? pos : pos - cursor + 1;
      if (gap > 0) {
        let run = commaCache[gap];
        if (run === undefined) run = commaCache[gap] = ','.repeat(gap);
        line += run;
      }
      line += pairs[i + 1];
      cursor = pos + 1;
    }
    if (cursor < ncols) {
      const gap = ncols - cursor;
      let run = commaCache[gap];
      if (run === undefined) run = commaCache[gap] = ','.repeat(gap);
      line += run;
    }
    out.push(line);
  }
} else {
  // Dense table: drop cells into a reused array at their sorted positions
  // and let the native join build the line.
  const cells = new Array(ncols).fill('');
  for (let r = 0; r < rows.length; r++) {
    const start = rowStarts[r];
    const end = rowStarts[r + 1];
    for (let i = start; i < end; i += 2) cells[posOfId[pairs[i]]] = pairs[i + 1];
    out.push(cells.join(','));
    for (let i = start; i < end; i += 2) cells[posOfId[pairs[i]]] = '';
  }
}

const outName = inName.endsWith('.in') ? inName.slice(0, -3) + '.out' : inName + '.out';
writeFileSync('/output/' + outName, out.join('\n') + '\n');
