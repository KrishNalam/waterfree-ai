"use client";

import { useLayoutEffect, useState, type RefObject } from "react";
import type { ConnectorWidths } from "@/lib/console";
import {
  connectorLinks,
  flowPeriodSeconds,
  type BoardRects,
  type ConnectorFlowsKw,
  type ConnectorLink,
  type Rect,
} from "@/lib/console-draw";
import s from "./console.module.css";
import { fmt } from "./format";

export type ConnectorsProps = {
  /** The positioned board element that contains the boxes (`[data-panel]`) — the SVG overlays it. */
  boardRef: RefObject<HTMLElement | null>;
  /** connectorWidths(reading, maxWidth) from lib/console.ts. */
  widths: ConnectorWidths;
  /** q_gh, q_tank_in, q_tank_out, q_dry, q_tower (kW), for the labels. */
  flows: ConnectorFlowsKw;
};

const COLOR: Record<ConnectorLink["key"], string> = {
  gh: "var(--con-heat)",
  tankIn: "var(--con-heat)",
  tankOut: "var(--con-heat)",
  dry: "var(--con-cool)",
  tower: "var(--con-water)",
};

function rectOf(board: DOMRect, el: Element | null): Rect | null {
  if (!el) return null;
  const e = el.getBoundingClientRect();
  return { l: e.left - board.left, r: e.right - board.left, t: e.top - board.top, b: e.bottom - board.top };
}

/** Measure the boxes inside `board`; null if a required box is missing. Heat store is optional (hidden at capacity 0). */
function measure(board: HTMLElement): BoardRects | null {
  const b = board.getBoundingClientRect();
  const q = (k: string) => rectOf(b, board.querySelector(`[data-panel="${k}"]`));
  const dc = q("dc");
  const water = q("water");
  const dry = q("dry");
  const gh = q("gh");
  if (!dc || !water || !dry || !gh) return null;
  return { dc, water, dry, gh, tank: q("tank") };
}

/**
 * SVG overlay: one curve per heat flow, stroke width proportional to its kW (zero flow -> not drawn). Positions are measured
 * from the board's boxes (re-measured on resize). Hidden by CSS at narrow widths; dash flow stops under prefers-reduced-motion.
 */
export function Connectors({ boardRef, widths, flows }: ConnectorsProps) {
  const [rects, setRects] = useState<BoardRects | null>(null);

  useLayoutEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    const update = () => setRects(measure(board));
    update();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    ro?.observe(board);
    board.querySelectorAll("[data-panel]").forEach((el) => ro?.observe(el));
    window.addEventListener("resize", update);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [boardRef]);

  const links = rects ? connectorLinks(rects, widths, flows) : [];
  return (
    <svg className={s["con-wires"]} aria-hidden="true" data-testid="connectors">
      {links
        .filter((l) => l.width > 0)
        .map((l) => {
          const period = flowPeriodSeconds(l.kw);
          return (
            <g key={l.key} data-link={l.key}>
              <path d={l.d} className={s["con-wire-back"]} style={{ strokeWidth: l.width + 4 }} />
              <path
                d={l.d}
                className={`${s["con-wire"]} ${period === null ? "" : s["con-wire-flow"]}`}
                style={{ strokeWidth: l.width, stroke: COLOR[l.key], animationDuration: period === null ? undefined : `${period}s` }}
                data-width={l.width}
              />
              {period !== null && (
                <g fill={l.key === "tower" ? "#ff4d4d" : "var(--con-heat)"} className={s["con-dots"]}>
                  {[0, 1, 2].map((i) => (
                    <circle key={i} r={3}>
                      <animateMotion dur={`${period * 2}s`} begin={`${-i * period * 2 / 3}s`} repeatCount="indefinite" path={l.d} />
                    </circle>
                  ))}
                </g>
              )}
              <text x={l.labelX} y={l.labelY} fill={COLOR[l.key]} textAnchor="middle">
                {fmt(l.kw)} kW
              </text>
            </g>
          );
        })}
    </svg>
  );
}
