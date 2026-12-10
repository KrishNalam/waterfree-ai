"use client";

import type { ReactNode, RefObject } from "react";
import b from "./Board.module.css";
import s from "./console.module.css";

export type ConsoleBoardProps = {
  /** Ref for `<Connectors boardRef=…/>`. */
  boardRef: RefObject<HTMLElement | null>;
  /** Reserve a grid row for the heat store (false when HeatStoreBox renders null). */
  hasTank: boolean;
  children: ReactNode;
};

/**
 * Plant-schematic grid for the boxes (data centre | site, greenhouse, heat store, dry cooler, cooling tower). Boxes place
 * themselves by their `con-box-<panel>` class; `<Connectors>` goes inside as the first child.
 */
export function ConsoleBoard({ boardRef, hasTank, children }: ConsoleBoardProps) {
  return (
    <section ref={boardRef} className={`${s["con-board"]} ${b.flow} ${hasTank ? `${s["con-board-tank"]} ${b.tank}` : ""}`} aria-label="Plant">
      {children}
    </section>
  );
}
