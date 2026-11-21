import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Channel } from "@tauri-apps/api/core";
import { attempt, call, toast, useStore } from "../lib/store";
import { ago, bytes, plural } from "../lib/format";
import type { FolderView, ScanEvent, Volume } from "../lib/types";
import { categoryInfo, categoryOf, crumbs, pathKey, rowsOf, tint, type Row } from "../lib/storage";
import { CARD_H, GAP, SRC_H, cardGrid, foldMore, placeCards, shareText, wheelGate, type Grid } from "../lib/cards";
import { Button } from "../components/ui";

const ROOT = "@root";
const DRIVES = "@drives";
const EASE_OUT = "cubic-bezier(.2,.8,.2,1)";
// Settles without overshoot.
const SPRING = "cubic-bezier(.22,1,.36,1)";

/** Measures a folder tree in the background with progress; never reads file contents. */
export function useMeasure(onDone: () => void) {
  const [progress, setProgress] = useState<{ files: number; bytes: number; current: string } | null>(null);
  const [running, setRunning] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const start = async (path: string) => {
    setRunning(true);
    setTarget(path);
    setProgress(null);
    const ch = new Channel<ScanEvent>();
    ch.onmessage = (m) => {
      if (m.event === "progress") setProgress(m.data);
      else {
        setRunning(false);
        setTarget(null);
        const r = m.data;
        toast(r.cancelled ? "Measurement stopped. Sizes weren't saved." : `Measured ${bytes(r.bytes)} in ${plural(r.files, "file")}${r.denied ? `. ${plural(r.denied, "item")} couldn't be read without administrator rights` : ""}.`, r.cancelled ? "warn" : "ok");
        onDone();
      }
    };
    const r = await attempt("start_scan", { roots: [path], onEvent: ch });
    if (!r.ok) {
      setRunning(false);
      setTarget(null);
      toast(r.error, "alarm");
    }
  };
  return { progress, running, target, start, stop: () => void call("cancel_scan") };
}

// One directory read per folder, kept briefly and shared, so hovering and the cards' contents strips don't read twice.
type Listed = { at: number; view: FolderView | null; error: string | null };
const listings = new Map<string, Listed>();
const inFlight = new Map<string, Promise<Listed>>();
const FRESH_MS = 30_000;
const isFresh = (path: string) => {
  const hit = listings.get(pathKey(path));
  return !!hit && Date.now() - hit.at < FRESH_MS;
};
const peek = (path: string) => listings.get(pathKey(path))?.view ?? null;
function listFolder(path: string): Promise<Listed> {
  const k = pathKey(path);
  const hit = listings.get(k);
  if (hit && Date.now() - hit.at < FRESH_MS) return Promise.resolve(hit);
  const pending = inFlight.get(k);
  if (pending) return pending;
  const p = attempt<FolderView>("list_folder", { path }).then((r) => {
    const v = { at: Date.now(), view: r.ok ? (r.value ?? null) : null, error: r.ok ? null : r.error };
    inFlight.delete(k);
    listings.set(k, v);
    if (listings.size > 200) listings.delete(listings.keys().next().value!);
    return v;
  });
  inFlight.set(k, p);
  return p;
}

function useListing(path: string | null, version: number) {
  const [state, setState] = useState<{ path: string; view: FolderView | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!path) return;
    let live = true;
    const t = setTimeout(() => void listFolder(path).then((v) => live && setState({ path, view: v.view, error: v.error })), isFresh(path) ? 0 : 60);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [path, version]);
  return state && state.path === path ? state : null;
}

// ---------- cards ----------

type Kind = "pc" | "drive" | "folder" | "file" | "more" | "note";
interface Card {
  id: string;
  kind: Kind;
  label: string;
  size: number | null;
  sizeText: string;
  /** Drives and This PC: how full. Everything else: share of the folder it is in. Null when unknown. */
  share: number | null;
  color: string;
  kindText: string;
  enterable: boolean;
  measurable: boolean;
  row?: Row;
  volume?: Volume;
  rest?: Row[];
  note?: string;
}

const driveLabel = (v: Volume) => `${v.root.slice(0, 2)} drive`;

function pcCard(volumes: Volume[]): Card {
  const total = volumes.reduce((t, v) => t + v.total, 0);
  const used = volumes.reduce((t, v) => t + v.total - v.free, 0);
  return { id: ROOT, kind: "pc", label: "This PC", size: used, sizeText: bytes(used), share: total ? used / total : null, color: "var(--color-sec-storage)", kindText: "This PC", enterable: true, measurable: false };
}

function driveCard(v: Volume): Card {
  const used = v.total - v.free;
  return { id: v.root, kind: "drive", label: driveLabel(v), size: used, sizeText: bytes(used), share: v.total ? used / v.total : null, color: "var(--color-disk)", kindText: "Drive", enterable: true, measurable: false, volume: v };
}

function rowKind(r: Row) {
  if (!r.item.is_dir) return "File";
  const c = categoryOf(r.item);
  return c === "folders" ? "Folder" : `Folder · ${categoryInfo[c].label}`;
}

function rowCard(r: Row, base: number | null): Card {
  const it = r.item;
  const sizeText = it.link ? "Link" : it.cloud_only ? "Online only" : r.size == null ? (it.is_dir ? "Not measured" : "–") : bytes(r.size);
  return {
    id: it.path,
    kind: it.is_dir ? "folder" : "file",
    label: it.name,
    size: r.size,
    sizeText,
    share: base && r.size != null ? r.size / base : null,
    color: tint(it),
    kindText: rowKind(r),
    enterable: it.is_dir && !it.link,
    measurable: it.is_dir && !it.link && !it.cloud_only && r.size == null,
    row: r,
  };
}

function moreCard(path: string, rest: Row[]): Card {
  const known = rest.reduce((t, r) => t + (r.size ?? 0), 0);
  return { id: `more:${path}`, kind: "more", label: `${rest.length} more`, size: known || null, sizeText: known ? bytes(known) : "–", share: null, color: "var(--color-faint)", kindText: "Smaller items", enterable: false, measurable: false, rest };
}

const noteCard = (id: string, label: string, note: string, color: string): Card => ({ id, kind: "note", label, size: null, sizeText: "", share: null, color, kindText: "Note", enterable: false, measurable: false, note });

interface Content {
  src: Card;
  cards: Card[] | null;
  view: FolderView | null;
}

/** What a level shows: the folder (or This PC) it opened, and the cards that came out of it. */
function levelContent(id: string, volumes: Volume[], data: ReturnType<typeof useListing>, cap: number): Content {
  if (id === DRIVES || id === ROOT) {
    const { shown } = foldMore(volumes, cap);
    return { src: pcCard(volumes), cards: shown.map(driveCard), view: null };
  }
  const vol = volumes.find((v) => pathKey(v.root) === pathKey(id));
  const view = data?.view ?? null;
  const self = view ? (view.sizes[pathKey(view.listing.path)] ?? null) : null;
  const parent = view?.listing.parent ? peek(view.listing.parent) : null;
  const parentSelf = parent && view?.listing.parent ? (parent.sizes[pathKey(view.listing.parent)] ?? null) : null;
  const name = crumbs(id).pop()?.label ?? id;
  const src: Card = vol
    ? { ...driveCard(vol), size: self?.bytes ?? null, sizeText: self ? bytes(self.bytes) : "Not measured" }
    : { id, kind: "folder", label: name, size: self?.bytes ?? null, sizeText: self ? bytes(self.bytes) : view ? "Not measured" : "Opening…", share: self && parentSelf?.bytes ? self.bytes / parentSelf.bytes : null, color: tint({ name, is_dir: true }), kindText: "Folder", enterable: false, measurable: false };
  if (!data) return { src, cards: null, view: null };
  if (data.error) return { src, cards: [noteCard("note:error", "Couldn't open", data.error.slice(0, 90), "var(--color-alarm)")], view };
  if (!view) return { src, cards: null, view };
  if (view.listing.denied) return { src, cards: [noteCard("note:denied", "Access denied", "Windows didn't allow reading this folder. It may need administrator rights. Nothing was changed.", "var(--color-warn)")], view };
  const rows = rowsOf(view);
  if (!rows.length) return { src, cards: [noteCard("note:empty", "Empty folder", "Nothing inside.", "var(--color-faint)")], view };
  const { shown, rest } = foldMore(rows, cap);
  const base = self?.bytes ?? null;
  const cards = shown.map((r) => rowCard(r, base));
  if (rest.length) cards.push(moreCard(view.listing.path, rest));
  return { src, cards, view };
}

const ICONS: Record<string, ReactNode> = {
  pc: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </svg>
  ),
  drive: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <rect x="3" y="6" width="18" height="12" rx="3" />
      <circle cx="16.5" cy="12" r="1.2" fill="currentColor" />
      <path d="M6.5 12h5" />
    </svg>
  ),
  folder: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5z" />
    </svg>
  ),
  file: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M7 3h7l4 4v14H7z" />
      <path d="M14 3v4h4" />
    </svg>
  ),
  more: (
    <svg viewBox="0 0 24 24" fill="currentColor">
      <circle cx="6" cy="12" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="18" cy="12" r="1.6" />
    </svg>
  ),
  note: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v5M12 16v.5" />
    </svg>
  ),
};

/** The biggest measured entries inside a folder, as a strip of their shares. Only shown once its listing is cached. */
function Inside({ card }: { card: Card }) {
  if (!card.enterable) return null;
  const view = peek(card.id);
  if (!view) return null;
  const base = view.sizes[pathKey(view.listing.path)]?.bytes ?? card.size;
  const top = rowsOf(view)
    .filter((r) => r.size != null)
    .slice(0, 5);
  if (!base || !top.length) return null;
  const rest = Math.max(1 - top.reduce((t, r) => t + r.size!, 0) / base, 0);
  return (
    <div className="space-inside">
      <div className="space-segs" aria-hidden>
        {top.map((r) => (
          <i key={r.item.path} style={{ flex: Math.max(r.size! / base, 0.015), background: tint(r.item) }} />
        ))}
        <i style={{ flex: rest, background: "rgb(255 255 255 / 0.08)" }} />
      </div>
      <span>{top.map((r) => r.item.name).join(" · ")}</span>
    </div>
  );
}

function CardBody({ card, measuring, canMeasure, onMeasure }: { card: Card; measuring: boolean; canMeasure: boolean; onMeasure: (path: string) => void }) {
  if (card.kind === "more")
    return (
      <>
        <div className="space-top">
          {ICONS.more}
          <span>Smaller items</span>
        </div>
        <div className="space-name">{card.label}</div>
        <div className="space-size">
          {card.sizeText} {card.size ? <small>measured</small> : null}
        </div>
        <div className="space-inside">
          <span>
            {card
              .rest!.slice(0, 4)
              .map((r) => r.item.name)
              .join(" · ")}
            …
          </span>
        </div>
      </>
    );
  if (card.kind === "note")
    return (
      <>
        <div className="space-top">
          {ICONS.note}
          <span>{card.label}</span>
        </div>
        <p className="space-note">{card.note}</p>
      </>
    );
  return (
    <>
      <div className="space-top">
        {ICONS[card.kind]}
        <span>{card.kindText}</span>
        {card.share != null && <span className="pct">{shareText(card.share)}</span>}
      </div>
      <div className="space-name" title={card.label}>
        {card.label}
      </div>
      <div className="space-size">{measuring ? "Measuring…" : card.sizeText}</div>
      {card.share != null && (
        <div className="space-bar">
          <i style={{ width: `${Math.max(card.share * 100, 1.2)}%` }} />
        </div>
      )}
      {card.measurable && !measuring ? (
        <button
          className="space-measure"
          disabled={!canMeasure}
          title={canMeasure ? "Read the sizes of everything inside. Only names and sizes are read." : "Another measurement is running"}
          onClick={(e) => {
            e.stopPropagation();
            onMeasure(card.id);
          }}
        >
          Measure
        </button>
      ) : (
        <Inside card={card} />
      )}
    </>
  );
}

// ---------- motion ----------

interface LevelDom {
  el: HTMLDivElement | null;
  src: HTMLElement | null;
  links: SVGSVGElement | null;
  cardEls: Map<string, HTMLElement>;
  cards: Card[];
  grid: Grid | null;
  flip: Promise<unknown>;
  popped: boolean;
}
const newDom = (): LevelDom => ({ el: null, src: null, links: null, cardEls: new Map(), cards: [], grid: null, flip: Promise.resolve(), popped: false });

const centre = (el: Element) => {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};
const done = (a: Animation) => a.finished.then(
  () => undefined,
  () => undefined,
);

function flipFrom(el: HTMLElement, from: DOMRect, ms: number) {
  const to = el.getBoundingClientRect();
  if (!to.width || !to.height) return Promise.resolve();
  return done(el.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})` }, { transform: "none" }], { duration: ms, easing: EASE_OUT }));
}

function cardEls(d: LevelDom) {
  return d.cards.map((c) => d.cardEls.get(c.id)).filter((e): e is HTMLElement => !!e);
}

function foldIn(d: LevelDom, T: (ms: number) => number) {
  if (!d.src) return Promise.resolve();
  const s = centre(d.src);
  d.links?.classList.remove("draw");
  if (d.links) d.links.style.opacity = "0";
  const els = cardEls(d);
  return Promise.all(
    els.map((c, i) => {
      c.getAnimations().forEach((a) => a.cancel());
      const m = centre(c);
      return done(c.animate([{ transform: "none", opacity: 1 }, { transform: `translate(${s.x - m.x}px, ${s.y - m.y}px) scale(.2)`, opacity: 0 }], { duration: T(320), delay: T(Math.max(0, Math.min(els.length, 24) - 1 - i) * 14), easing: "cubic-bezier(.55,0,.75,.2)", fill: "forwards" }));
    }),
  );
}

// ---------- levels ----------

interface LevelProps {
  id: string;
  depth: number;
  grid: Grid;
  volumes: Volume[];
  version: number;
  hiddenId: string | null;
  focusId: string | null;
  measuring: string | null;
  canMeasure: boolean;
  pulses: boolean;
  dom: LevelDom;
  entry: DOMRect | null;
  T: (ms: number) => number;
  onSettled: () => void;
  onPick: (card: Card, el: HTMLElement) => void;
  onHover: (card: Card | null, el?: HTMLElement, src?: boolean) => void;
  onFocusCard: (index: number) => void;
  onMeasure: (path: string) => void;
}

/** Cards per level before the smallest fold into one "more" card that opens the list view. */
const LEVEL_CAP = 400;

const levelClass = (depth: number, hero: boolean) => `space-level ${depth === 0 ? "" : hero ? "gone" : depth === 1 ? "behind" : "behind2"}`;

function Level(p: LevelProps) {
  const { id, depth, grid, dom } = p;
  const folder = id === ROOT || id === DRIVES ? null : id;
  const data = useListing(folder, p.version);
  // Every entry gets a card (the level scrolls); only a very large folder folds its smallest into "more".
  const content = useMemo(() => levelContent(id, p.volumes, data, LEVEL_CAP), [id, p.volumes, data]);
  const cards = content.cards;
  const places = useMemo(() => placeCards(cards?.length ?? 0, grid), [cards, grid]);
  const [, bump] = useState(0);
  dom.cards = cards ?? [];
  dom.grid = grid;

  // The open folder grows out of the card that was clicked.
  useLayoutEffect(() => {
    // A level remounted from further back still needs its first reveal (at least its connectors drawn).
    dom.popped = false;
    dom.flip = p.entry && dom.src ? flipFrom(dom.src, p.entry, p.T(620)) : Promise.resolve();
    void dom.flip.then(p.onSettled);
    // Runs once per level: the entry rectangle only matters at the moment the level opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Its contents spring out of it the first time they're known.
  useLayoutEffect(() => {
    if (!cards || dom.popped) return;
    dom.popped = true;
    const links = dom.links;
    if (depth !== 0) {
      links?.classList.add("draw");
      return;
    }
    const els = cardEls(dom);
    els.forEach((e) => (e.style.opacity = "0"));
    links?.classList.remove("draw");
    void dom.flip.then(() => {
      els.forEach((e) => (e.style.opacity = ""));
      if (!dom.src) return;
      const s = centre(dom.src);
      els.forEach((c, i) => {
        const m = centre(c);
        c.animate([{ transform: `translate(${s.x - m.x}px, ${s.y - m.y}px) scale(.2)`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: p.T(620), delay: p.T(Math.min(i, 24) * 38), easing: SPRING, fill: "backwards" });
      });
      setTimeout(() => links?.classList.add("draw"), p.T(260));
    });
  }, [cards, depth, dom, p]);

  // Read the biggest folders' own listings in the background so their cards can show what's inside.
  const want = useMemo(
    () =>
      (cards ?? [])
        .filter((c) => c.enterable && (c.kind === "drive" || c.size != null))
        .slice(0, 6)
        .map((c) => c.id)
        .join("|"),
    [cards],
  );
  useEffect(() => {
    if (depth !== 0 || !want) return;
    let live = true;
    const t = setTimeout(async () => {
      for (const path of want.split("|")) {
        if (!live) return;
        if (!isFresh(path)) await listFolder(path);
      }
      if (live) bump((n) => n + 1);
    }, 450);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [want, depth, p.version]);

  const hero = id === ROOT;
  if (hero) {
    const pc = content.src;
    return (
      <div ref={(el) => void (dom.el = el)} className={levelClass(depth, true)}>
        <div
          ref={(el) => void (dom.src = el)}
          role="button"
          tabIndex={depth === 0 ? 0 : -1}
          aria-label={`This PC, ${pc.sizeText} used. Open`}
          className="space-card space-hero"
          style={{ "--c": pc.color, width: Math.min(470, grid.width - 32), left: (grid.width - Math.min(470, grid.width - 32)) / 2, top: Math.max(70, grid.gridTop - 110), visibility: p.hiddenId ? "hidden" : undefined } as CSSProperties}
          onClick={(e) => p.onPick(pc, e.currentTarget)}
        >
          <div className="label">
            {ICONS.pc}
            This PC
          </div>
          <div className="space-name">THIS PC</div>
          <div className="space-size">
            {bytes(pc.size)} used of {bytes(p.volumes.reduce((t, v) => t + v.total, 0))} · {plural(p.volumes.length, "drive")}
          </div>
          <div className="space-bar">
            <i style={{ width: `${(pc.share ?? 0) * 100}%` }} />
          </div>
          <div className="drives">
            {p.volumes.map((v) => (
              <div key={v.root}>
                <b>{driveLabel(v)}</b>
                {bytes(v.total - v.free)} of {bytes(v.total)}
              </div>
            ))}
          </div>
          <div className="go">
            <i />
            Click or scroll to open
          </div>
        </div>
      </div>
    );
  }

  const src = content.src;
  const srcLeft = (grid.width - grid.srcW) / 2;
  const sx = grid.width / 2;
  const sy = grid.srcTop + SRC_H;
  const trunk = grid.gridTop - 30;
  const srcSize = src.size;
  const visible = grid.cols * grid.rows;
  // Room for every card plus the footer, so the last row can scroll clear of it.
  const contentH = places.length ? places[places.length - 1].top + CARD_H + 72 : undefined;
  return (
    <div ref={(el) => void (dom.el = el)} className={`${levelClass(depth, false)} ${depth === 0 ? "scroll-thin space-scroll" : ""}`}>
      <svg ref={(el) => void (dom.links = el)} className="space-links" aria-hidden style={{ height: contentH }}>
        {cards?.map((c, i) => {
          const at = places[i];
          const weight = srcSize && c.size != null ? Math.min(1, c.size / srcSize) : 0;
          const gx = at.left - GAP / 2;
          const cy = at.top + CARD_H / 2;
          const d = rounded([
            [sx, sy],
            [sx, trunk],
            [gx, trunk],
            [gx, cy],
            [at.left + 2, cy],
          ]);
          const open = c.size == null && c.kind !== "more";
          return (
            <g key={c.id}>
              <path d={d} pathLength={100} className={`base ${open ? "open" : ""}`} style={{ stroke: c.color, strokeOpacity: 0.38, strokeWidth: 1 + 3.2 * Math.sqrt(weight) }} />
              {p.pulses && depth === 0 && weight > 0 && i < visible && (
                <path
                  d={d}
                  pathLength={100}
                  className="pulse"
                  style={{ stroke: c.color, strokeWidth: 2 + 3 * Math.sqrt(weight), animationDuration: `${(3.2 - 2.2 * Math.sqrt(weight)).toFixed(2)}s`, animationDelay: `${-((i * 0.37) % 3)}s`, filter: `drop-shadow(0 0 4px ${c.color})` }}
                />
              )}
            </g>
          );
        })}
      </svg>

      <div
        ref={(el) => void (dom.src = el)}
        className="space-card space-src"
        style={{ "--c": src.color, width: grid.srcW, left: srcLeft, top: grid.srcTop } as CSSProperties}
        onPointerEnter={(e) => p.onHover(src, e.currentTarget, true)}
        onPointerLeave={() => p.onHover(null)}
      >
        <div className="ico">{ICONS[src.kind]}</div>
        <div className="space-name">{src.label}</div>
        <div className="space-size">{p.measuring && pathKey(p.measuring) === pathKey(id) ? "Measuring…" : src.sizeText}</div>
        <div className="path">
          {id === DRIVES ? "This PC" : id}
          {src.share != null ? ` · ${src.kind === "folder" ? `${shareText(src.share)} of its parent` : `${shareText(src.share)} full · ${bytes(src.kind === "drive" ? src.volume?.total : p.volumes.reduce((t, v) => t + v.total, 0))}`}` : ""}
        </div>
        {src.share != null && (
          <div className="space-bar">
            <i style={{ width: `${src.share * 100}%` }} />
          </div>
        )}
      </div>

      {cards?.map((c, i) => {
        const at = places[i];
        const hidden = !!p.hiddenId && pathKey(p.hiddenId) === pathKey(c.id);
        const measuring = !!p.measuring && pathKey(p.measuring) === pathKey(c.id);
        return (
          <div
            key={c.id}
            ref={(el) => void (el ? dom.cardEls.set(c.id, el) : dom.cardEls.delete(c.id))}
            role="button"
            tabIndex={depth === 0 && p.focusId === c.id ? 0 : -1}
            aria-label={`${c.label}, ${c.kind === "note" ? c.note : c.sizeText}`}
            className={`space-card ${p.focusId === c.id && depth === 0 ? "focus" : ""} ${c.size == null && c.kind !== "more" ? "open" : ""} ${c.kind === "note" ? "note" : ""}`}
            style={{ "--c": c.color, left: at.left, top: at.top, width: grid.cw, height: CARD_H, visibility: hidden ? "hidden" : undefined } as CSSProperties}
            onClick={(e) => p.onPick(c, e.currentTarget)}
            onPointerEnter={(e) => {
              p.onFocusCard(i);
              p.onHover(c, e.currentTarget);
            }}
            onPointerLeave={() => p.onHover(null)}
          >
            <CardBody card={c} measuring={measuring} canMeasure={p.canMeasure} onMeasure={p.onMeasure} />
          </div>
        );
      })}
      {!cards && (
        <p className="space-loading" style={{ top: grid.gridTop }}>
          Opening {src.label}
        </p>
      )}
    </div>
  );
}

/** A path through the points with rounded corners, so connectors read like circuit traces. */
function rounded(pts: [number, number][], r = 10) {
  let s = `M ${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i - 1];
    const [x, y] = pts[i];
    const [nx, ny] = pts[i + 1];
    const a = Math.min(r, Math.hypot(x - px, y - py) / 2);
    const b = Math.min(r, Math.hypot(nx - x, ny - y) / 2);
    const ux = Math.sign(x - px);
    const uy = Math.sign(y - py);
    const vx = Math.sign(nx - x);
    const vy = Math.sign(ny - y);
    s += ` L ${x - ux * a} ${y - uy * a} Q ${x} ${y} ${x + vx * b} ${y + vy * b}`;
  }
  const [lx, ly] = pts[pts.length - 1];
  return `${s} L ${lx} ${ly}`;
}

// ---------- details ----------

function Row2({ label, value, share, color }: { label: string; value: string; share?: number; color?: string }) {
  return (
    <div className="space-row">
      <span className="truncate">{label}</span>
      <span>{value}</span>
      {share != null && (
        <div className="space-bar">
          <i style={{ width: `${Math.max(share * 100, 1)}%`, background: color, boxShadow: "none" }} />
        </div>
      )}
    </div>
  );
}

function Details({ card, isSrc, version, volumes }: { card: Card; isSrc: boolean; version: number; volumes: Volume[] }) {
  const listPath = card.kind === "drive" || card.kind === "folder" ? card.id : null;
  const data = useListing(listPath, version);
  const view = data?.view ?? null;
  const rows = useMemo(() => rowsOf(view), [view]);
  const head = (
    <>
      <div className="space-top" style={{ "--c": card.color } as CSSProperties}>
        {ICONS[card.kind]}
        <span>{card.kindText}</span>
      </div>
      <h3>{card.label}</h3>
      {card.kind !== "pc" && card.kind !== "note" && <div className="p">{card.kind === "more" ? `In ${card.id.slice(5)}` : card.id}</div>}
    </>
  );
  if (card.kind === "pc")
    return (
      <>
        {head}
        {volumes.map((v) => (
          <Row2 key={v.root} label={`${driveLabel(v)} · ${v.filesystem}`} value={`${bytes(v.free)} free of ${bytes(v.total)}`} share={(v.total - v.free) / v.total} color="var(--color-disk)" />
        ))}
        <div className="hint">Capacity and free space come from Windows for each drive.</div>
      </>
    );
  if (card.kind === "note")
    return (
      <>
        {head}
        <div className="hint">{card.note}</div>
      </>
    );
  if (card.kind === "more")
    return (
      <>
        {head}
        <h4>Largest of them</h4>
        {card.rest!.slice(0, 6).map((r) => (
          <Row2 key={r.item.path} label={r.item.name} value={r.size == null ? (r.item.is_dir ? "Not measured" : "–") : bytes(r.size)} />
        ))}
        <div className="hint">Click to see all {card.rest!.length} in List and map.</div>
      </>
    );
  const it = card.row?.item;
  if (it && (it.link || it.cloud_only))
    return (
      <>
        {head}
        <dl>
          <dt>Size</dt>
          <dd>{it.link ? "A link to another place, not followed" : "Online only, not on this PC"}</dd>
        </dl>
        <div className="hint">Not counted, so nothing is measured twice.</div>
      </>
    );
  if (card.kind === "file")
    return (
      <>
        {head}
        <dl>
          <dt>Size</dt>
          <dd>
            {bytes(card.size)}
            {card.share != null && ` · ${shareText(card.share)} of this folder`}
          </dd>
          <dt>Type</dt>
          <dd>{it?.name.includes(".") ? `${it.name.split(".").pop()!.toUpperCase()} file` : "File"}</dd>
          <dt>Modified</dt>
          <dd>{it?.modified ? new Date(it.modified * 1000).toLocaleString() : "–"}</dd>
        </dl>
        <div className="hint">Only the file's name, size and date are read, never its contents.</div>
      </>
    );
  const self = view ? (view.sizes[pathKey(view.listing.path)] ?? null) : null;
  const stale = self && view ? self.scanned_at < view.stale_before : false;
  const base = self?.bytes ?? null;
  const top = rows.filter((r) => r.size != null).slice(0, 5);
  const v = card.volume;
  return (
    <>
      {head}
      <dl>
        {v && (
          <>
            <dt>Drive</dt>
            <dd>
              {bytes(v.total - v.free)} used of {bytes(v.total)} · {v.filesystem}
            </dd>
          </>
        )}
        <dt>{v ? "Measured" : "Size"}</dt>
        <dd>
          {v ? (self ? bytes(self.bytes) : "Not measured") : card.size != null ? bytes(card.size) : self ? bytes(self.bytes) : "Not measured"}
          {!v && card.share != null && ` · ${shareText(card.share)} of its parent`}
        </dd>
        <dt>When</dt>
        <dd>
          {self ? `${ago(self.scanned_at)} · ${plural(self.files, "file")}` : "Never, or below the cache size limit"}
          {stale && <span className="text-warn"> · older than your setting</span>}
        </dd>
        <dt>Inside</dt>
        <dd>{view ? `${plural(rows.filter((r) => r.item.is_dir).length, "folder")} · ${plural(rows.filter((r) => !r.item.is_dir).length, "file")}` : data?.error ? "Couldn't read" : "Reading…"}</dd>
        {view?.listing.denied && (
          <>
            <dt>Access</dt>
            <dd>Windows didn't allow reading it. Nothing was changed.</dd>
          </>
        )}
      </dl>
      {top.length > 0 && base ? (
        <>
          <h4>Biggest inside</h4>
          {top.map((r) => (
            <Row2 key={r.item.path} label={r.item.name} value={bytes(r.size)} share={r.size! / base} color={tint(r.item)} />
          ))}
        </>
      ) : null}
      <div className="hint">{isSrc ? "This is the folder you're in. Scroll up or press Backspace to go back." : self ? "Click or scroll down to open it." : "Measure it to see sizes. Only names and sizes are read."}</div>
    </>
  );
}

// ---------- the view ----------

type Hover = { card: Card; el: HTMLElement; src: boolean };

export default function StorageSpace({ initial, onAnalyze, onPlace }: { initial: string | null; onAnalyze: (path: string) => void; onPlace?: (path: string | null) => void }) {
  const volumes = useStore((s) => s.volumes);
  const reduced = useStore((s) => s.reducedMotion);
  const preview = useStore((s) => s.preview);
  const host = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const grid = useMemo(() => (size.w ? cardGrid(size.w, size.h) : null), [size]);
  const T = useCallback((ms: number) => (reduced ? 1 : ms), [reduced]);

  // The trail of levels: This PC, its drives, then folder paths.
  const [trail, setTrail] = useState<string[]>(() => (initial ? [ROOT, DRIVES, ...crumbs(initial).map((c) => c.path)] : [ROOT]));
  const trailRef = useRef(trail);
  trailRef.current = trail;
  const level = trail[trail.length - 1];
  const folder = level === ROOT || level === DRIVES ? null : level;
  const [version, setVersion] = useState(0);
  const measure = useMeasure(() => {
    listings.clear();
    setVersion((v) => v + 1);
  });
  const current = useListing(folder, version);
  useEffect(() => onPlace?.(folder), [folder, onPlace]);
  const self = current?.view ? (current.view.sizes[pathKey(current.view.listing.path)] ?? null) : null;

  const doms = useRef(new Map<string, LevelDom>());
  const domOf = (id: string) => {
    let d = doms.current.get(id);
    if (!d) doms.current.set(id, (d = newDom()));
    return d;
  };
  useEffect(() => {
    const keep = new Set(trail);
    for (const k of doms.current.keys()) if (!keep.has(k)) doms.current.delete(k);
  }, [trail]);

  const busy = useRef(false);
  const entry = useRef<{ id: string; from: DOMRect } | null>(null);
  const [focus, setFocus] = useState(0);
  const byKeyboard = useRef(false);
  const [hover, setHover] = useState<Hover | null>(null);
  const hoverTimer = useRef(0);

  useEffect(() => {
    const el = host.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const showHover = useCallback((card: Card | null, el?: HTMLElement, src = false, now = false) => {
    clearTimeout(hoverTimer.current);
    if (card && el) hoverTimer.current = window.setTimeout(() => setHover({ card, el, src }), now ? 0 : 240);
    else if (now) setHover(null);
    else hoverTimer.current = window.setTimeout(() => setHover(null), 160);
  }, []);
  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  const goIn = useCallback(
    (card: Card, el: HTMLElement) => {
      if (busy.current) return;
      if (card.kind === "more") {
        onAnalyze(folder ?? "");
        return;
      }
      if (!card.enterable) {
        showHover(card, el, false, true);
        return;
      }
      busy.current = true;
      showHover(null, undefined, false, true);
      const next = card.id === ROOT ? DRIVES : card.id;
      const mine = { id: next, from: el.getBoundingClientRect() };
      entry.current = mine;
      // Never leave input locked if the level fails to open.
      window.setTimeout(() => {
        if (entry.current !== mine) return;
        entry.current = null;
        busy.current = false;
      }, 1500);
      byKeyboard.current = false;
      setFocus(0);
      setTrail((t) => [...t, next]);
    },
    [folder, onAnalyze, showHover],
  );

  const goOut = useCallback(
    async (steps = 1) => {
      if (busy.current || trailRef.current.length < 2) return;
      busy.current = true;
      showHover(null, undefined, false, true);
      let from = "";
      try {
        for (let k = 0; k < steps && trailRef.current.length > 1; k++) {
          const t = trailRef.current;
          const topId = t[t.length - 1];
          const parentId = t[t.length - 2];
          const top = domOf(topId);
          const parent = domOf(parentId);
          await foldIn(top, T);
          // Where the folder's card sits once its parent level is back in front: measured with the
          // parent snapped forward, then the parent is let go so it glides forward with its transition.
          const back = parent.cards.find((c) => pathKey(c.id) === pathKey(topId));
          const hidden = parentId === ROOT ? parent.src : back ? (parent.cardEls.get(back.id) ?? null) : null;
          let target: DOMRect | null = null;
          if (parent.el) {
            const cls = parent.el.className;
            parent.el.style.transition = "none";
            parent.el.className = "space-level";
            target = hidden?.getBoundingClientRect() ?? null;
            parent.el.className = cls;
            void parent.el.offsetWidth;
            parent.el.style.transition = "";
            parent.el.className = "space-level";
          }
          if (t.length > 2 && t[t.length - 3] !== ROOT) {
            const under = domOf(t[t.length - 3]);
            if (under.el) under.el.className = "space-level behind";
          }
          if (top.src) {
            const r = top.src.getBoundingClientRect();
            const keyframe = target ? { transform: `translate(${target.left - r.left}px, ${target.top - r.top}px) scale(${target.width / r.width}, ${target.height / r.height})` } : { opacity: 0 };
            await done(top.src.animate([{ transform: "none", opacity: 1 }, keyframe], { duration: T(560), easing: EASE_OUT, fill: "forwards" }));
          }
          from = topId;
          flushSync(() => setTrail(t.slice(0, -1)));
        }
      } finally {
        busy.current = false;
      }
      const P = domOf(trailRef.current[trailRef.current.length - 1]);
      const i = P.cards.findIndex((c) => pathKey(c.id) === pathKey(from));
      byKeyboard.current = false;
      setFocus(Math.max(0, i));
    },
    // domOf only reads a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [T, showHover],
  );

  const enterFocused = useCallback(() => {
    const d = domOf(trailRef.current[trailRef.current.length - 1]);
    if (trailRef.current.length === 1) {
      if (d.src && volumes) goIn(pcCard(volumes), d.src);
      return;
    }
    const c = d.cards[focus];
    const el = c && d.cardEls.get(c.id);
    if (c && el && c.kind !== "more" && c.enterable) goIn(c, el);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, goIn, volumes]);

  // Scroll down goes into the chosen card, scroll up comes back out: one step per gesture.
  const actions = useRef({ enterFocused, goOut });
  actions.current = { enterFocused, goOut };
  useEffect(() => {
    const el = host.current!;
    const gate = wheelGate();
    let scrolledAt = -Infinity;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return;
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      // A level with more cards than fit scrolls like a page; the wheel changes level only from its top edge
      // (up, to go back out), and not while the same flick is still scrolling.
      const t = trailRef.current;
      const lvl = doms.current.get(t[t.length - 1])?.el;
      if (lvl && lvl.scrollHeight > lvl.clientHeight + 1) {
        const atTop = lvl.scrollTop <= 0;
        const atBottom = lvl.scrollTop + lvl.clientHeight >= lvl.scrollHeight - 1;
        if ((dy > 0 && !atBottom) || (dy < 0 && !atTop)) {
          scrolledAt = e.timeStamp;
          return;
        }
        e.preventDefault();
        if (dy > 0 || e.timeStamp - scrolledAt < 450) return;
      }
      e.preventDefault();
      const step = gate(dy, e.timeStamp);
      if (!step || busy.current) return;
      if (step > 0) actions.current.enterFocused();
      else void actions.current.goOut(1);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if (document.querySelector("dialog[open]")) return;
      const onButton = e.target instanceof HTMLButtonElement || e.target instanceof HTMLAnchorElement;
      const t = trailRef.current;
      const d = domOf(t[t.length - 1]);
      const cols = d.grid?.cols ?? 1;
      const move = ({ ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols } as Record<string, number>)[e.key];
      if (move && t.length > 1) {
        e.preventDefault();
        if (busy.current || !d.cards.length) return;
        const next = Math.max(0, Math.min(d.cards.length - 1, focus + move));
        byKeyboard.current = true;
        setFocus(next);
        const c = d.cards[next];
        const el = d.cardEls.get(c.id);
        el?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
        if (el) showHover(c, el, false, true);
      } else if ((e.key === "Enter" || e.key === " ") && !onButton) {
        e.preventDefault();
        if (busy.current) return;
        const c = d.cards[focus];
        if (t.length > 1 && c?.kind === "more") onAnalyze(folder ?? "");
        else enterFocused();
      } else if (e.key === "Backspace") {
        e.preventDefault();        void goOut(1);
      } else if (e.key === "Escape") {
        if (hover) showHover(null, undefined, false, true);
        else void goOut(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, enterFocused, goOut, hover, folder, onAnalyze, showHover]);

  // Keyboard focus follows the chosen card so screen readers announce it.
  useEffect(() => {
    if (!byKeyboard.current) return;
    const d = domOf(level);
    const c = d.cards[focus];
    if (c) d.cardEls.get(c.id)?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, level]);

  // Details hang under (or over) the card they describe and let the pointer through, so scrolling still works.
  const det = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = det.current;
    if (!el || !hover || !host.current) return;
    const h = host.current.getBoundingClientRect();
    const r = hover.el.getBoundingClientRect();
    el.style.width = `${Math.min(Math.max(r.width, 300), h.width - 24)}px`;
    const w = el.offsetWidth;
    const hh = el.offsetHeight;
    const below = r.bottom + 8 + hh < h.bottom - 44;
    const x = Math.max(12, Math.min(h.width - w - 12, r.left - h.left + r.width / 2 - w / 2));
    const y = below ? r.bottom - h.top + 8 : Math.max(52, r.top - h.top - 8 - hh);
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
  });

  const chain = trail.filter((t) => t !== ROOT);
  const label = (t: string) => (t === DRIVES ? "This PC" : (crumbs(t).pop()?.label ?? t));
  const shown = trail.slice(-3);
  const frontDom = domOf(level);
  const focusId = frontDom.cards[focus]?.id ?? null;

  return (
    <div ref={host} className="space relative min-h-0 flex-1 overflow-hidden">
      <div className="space-grid-bg" aria-hidden />
      {grid &&
        volumes &&
        shown.map((id, i) => {
          const depth = shown.length - 1 - i;
          const k = trail.length - shown.length + i;
          return (
            <Level
              key={id}
              id={id}
              depth={depth}
              grid={grid}
              volumes={volumes}
              version={version}
              hiddenId={trail[k + 1] ?? null}
              focusId={depth === 0 ? focusId : null}
              measuring={measure.target}
              canMeasure={!measure.running && !preview}
              pulses={!reduced}
              dom={domOf(id)}
              entry={entry.current?.id === id ? entry.current.from : null}
              T={T}
              onSettled={() => {
                if (entry.current?.id === id) {
                  entry.current = null;
                  busy.current = false;
                }
              }}
              onPick={goIn}
              onHover={(c, el, src) => (c ? showHover(c, el, src) : showHover(null))}
              onFocusCard={(n) => {
                if (depth !== 0) return;
                byKeyboard.current = false;
                setFocus(n);
              }}
              onMeasure={(p) => void measure.start(p)}
            />
          );
        })}

      <div className="space-topbar">
      <nav aria-label="Where you are" className="space-crumbs">
        <button disabled={trail.length < 2} onClick={() => void goOut(1)} title="Back out to the parent (Backspace or scroll up)">
          ← Back
        </button>
        {(chain.length ? chain : [DRIVES]).map((t, i, all) => (
          <span key={t} className="contents">
            {i > 0 && <span className="sep">›</span>}
            <button disabled={!chain.length || i === all.length - 1} onClick={() => void goOut(all.length - 1 - i)}>
              {label(t)}
            </button>
          </span>
        ))}
      </nav>
      {folder && (
        <div className="space-actions">
          {measure.running ? (
            <Button size="sm" onClick={measure.stop}>
              Stop measuring
            </Button>
          ) : (
            <Button size="sm" variant={self ? "quiet" : "primary"} disabled={preview} onClick={() => void measure.start(folder)}>
              {self ? "Measure again" : "Measure this folder"}
            </Button>
          )}
          <Button size="sm" onClick={() => void attempt("open_folder", { path: folder }).then((r) => !r.ok && toast(r.error, "alarm"))}>
            Open in File Explorer
          </Button>
          <Button size="sm" onClick={() => onAnalyze(folder)}>
            List and map
          </Button>
        </div>
      )}
      </div>

      {hover && (
        <div ref={det} className="space-details" role="tooltip">
          <Details card={hover.card} isSrc={hover.src} version={version} volumes={volumes ?? []} />
        </div>
      )}

      <footer className="space-footer">
        <div>
          {measure.running ? (
            <span role="status">
              Measuring {measure.target}: {measure.progress ? `${plural(measure.progress.files, "file")}, ${bytes(measure.progress.bytes)} so far` : "starting"}.{" "}
              <button className="cursor-pointer text-ink hover:underline" onClick={measure.stop}>
                Stop
              </button>
            </span>
          ) : (
            <>
              Click or scroll down to open · scroll up or <kbd>Backspace</kbd> to go back · hover for details · <kbd>←</kbd>
              <kbd>→</kbd>
              <kbd>↑</kbd>
              <kbd>↓</kbd> choose. Read-only: no file is opened, changed or deleted.
            </>
          )}
        </div>
        <div className="legend">
          {Object.entries(categoryInfo).map(([k, v]) => (
            <span key={k}>
              <i style={{ background: v.color }} />
              {v.label}
            </span>
          ))}
        </div>
      </footer>
      <span className="sr-only" aria-live="polite">
        {hover ? `${hover.card.label}, ${hover.card.kind === "note" ? hover.card.note : hover.card.sizeText}` : label(level)}
      </span>
      {!volumes && <p className="absolute inset-0 grid place-items-center text-dim">Reading drives</p>}
    </div>
  );
}
