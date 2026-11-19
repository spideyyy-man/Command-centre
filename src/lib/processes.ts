import type { ProcessRow } from "./types";

export type Mode = "list" | "apps" | "tree";
export type SortKey = "name" | "pid" | "parent" | "cpu" | "ram" | "gpu" | "io" | "net" | "start";

export interface Row {
  key: string;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
  count: number;
  process: ProcessRow;
  net: number;
  isGroup: boolean;
}

export interface BuildOptions {
  mode: Mode;
  sort: SortKey;
  descending: boolean;
  query: string;
  app: string;
  expanded: ReadonlySet<string>;
  connections: ReadonlyMap<number, number>;
  pathOf: (p: ProcessRow) => string | undefined;
}

const io = (p: ProcessRow) => (p.read ?? 0) + (p.write ?? 0);
export const keyOf = (p: ProcessRow) => `${p.pid}:${p.start}`;

function compare(sort: SortKey, net: (r: ProcessRow) => number) {
  const by = (p: ProcessRow): number | string => {
    switch (sort) {
      case "name":
        return p.name.toLowerCase();
      case "pid":
        return p.pid;
      case "parent":
        return p.parent ?? -1;
      case "cpu":
        return p.cpu ?? -1;
      case "ram":
        return p.ram;
      case "gpu":
        return p.gpu ?? -1;
      case "io":
        return io(p);
      case "net":
        return net(p);
      case "start":
        return Number(p.start);
    }
  };
  return (a: ProcessRow, b: ProcessRow) => {
    const [x, y] = [by(a), by(b)];
    return x < y ? -1 : x > y ? 1 : a.pid - b.pid;
  };
}

/** Totals for a group. RAM uses private memory, because working sets double-count shared pages. */
function sum(name: string, members: ProcessRow[]): ProcessRow {
  const add = (f: (p: ProcessRow) => number) => members.reduce((t, p) => t + f(p), 0);
  // Unavailable stays unavailable: a group with no readings has no total, not a total of 0.
  const fold = (f: (p: ProcessRow) => number | null, join: (a: number, b: number) => number) => {
    let out: number | null = null;
    for (const p of members) {
      const v = f(p);
      if (v != null) out = out == null ? v : join(out, v);
    }
    return out;
  };
  const total = (f: (p: ProcessRow) => number | null) => fold(f, (a, b) => a + b);
  return {
    ...members[0],
    name,
    cpu: total((p) => p.cpu),
    ram: add((p) => p.ram),
    ws: add((p) => p.ws),
    commit: add((p) => p.commit),
    threads: add((p) => p.threads),
    read: total((p) => p.read),
    write: total((p) => p.write),
    gpu: fold((p) => p.gpu, Math.max),
    suspended: members.every((p) => p.suspended),
  };
}

export function buildRows(all: ProcessRow[], o: BuildOptions): Row[] {
  const q = o.query.trim().toLowerCase();
  const matches = (p: ProcessRow) =>
    (!o.app || p.name === o.app) &&
    (!q || p.name.toLowerCase().includes(q) || String(p.pid) === q || (o.pathOf(p) ?? "").toLowerCase().includes(q));
  const net = (p: ProcessRow) => o.connections.get(p.pid) ?? 0;
  const order = compare(o.sort, net);
  const sorted = (rows: ProcessRow[]) => {
    const copy = [...rows].sort(order);
    return o.descending ? copy.reverse() : copy;
  };
  const flat = (p: ProcessRow): Row => ({
    key: keyOf(p),
    depth: 0,
    hasChildren: false,
    expanded: false,
    count: 1,
    process: p,
    net: net(p),
    isGroup: false,
  });

  const visible = all.filter((p) => p.pid !== 0 && matches(p));
  if (o.mode === "list") return sorted(visible).map(flat);

  if (o.mode === "apps") {
    const groups = new Map<string, ProcessRow[]>();
    for (const p of visible) {
      const list = groups.get(p.name);
      if (list) list.push(p);
      else groups.set(p.name, [p]);
    }
    const heads = sorted([...groups.entries()].map(([name, list]) => sum(name, list)));
    const out: Row[] = [];
    for (const head of heads) {
      const members = groups.get(head.name)!;
      const key = `app:${head.name}`;
      const expanded = o.expanded.has(key);
      out.push({
        key,
        depth: 0,
        hasChildren: members.length > 1,
        expanded,
        count: members.length,
        process: head,
        net: members.reduce((t, p) => t + net(p), 0),
        isGroup: true,
      });
      if (expanded) for (const p of sorted(members)) out.push({ ...flat(p), depth: 1 });
    }
    return out;
  }

  // Tree. While filtering, ancestors of a match stay visible so the result keeps its context.
  const byPid = new Map(all.map((p) => [p.pid, p]));
  const children = new Map<number, ProcessRow[]>();
  const roots: ProcessRow[] = [];
  const shown = new Set<number>();
  for (const p of visible) {
    let cursor: ProcessRow | undefined = p;
    while (cursor && !shown.has(cursor.pid)) {
      shown.add(cursor.pid);
      cursor = cursor.parent != null ? byPid.get(cursor.parent) : undefined;
    }
  }
  for (const p of all) {
    if (p.pid === 0 || !shown.has(p.pid)) continue;
    if (p.parent != null && p.parent !== 0 && shown.has(p.parent)) {
      const list = children.get(p.parent);
      if (list) list.push(p);
      else children.set(p.parent, [p]);
    } else {
      roots.push(p);
    }
  }
  const out: Row[] = [];
  const visit = (p: ProcessRow, depth: number) => {
    const kids = children.get(p.pid);
    const key = keyOf(p);
    // A search opens the branches that contain matches.
    const expanded = !!q || !!o.app || o.expanded.has(key);
    out.push({ ...flat(p), depth, hasChildren: !!kids, expanded });
    if (kids && expanded) for (const k of sorted(kids)) visit(k, depth + 1);
  };
  for (const r of sorted(roots)) visit(r, 0);
  return out;
}
