"use client";

import type { ReactNode, RefObject } from "react";
import s from "./console.module.css";

export type ConsoleBoardProps = {
  /** Ref for `<Connectors boardRef=…/>`. */
  boardRef: RefObject<HTMLElement | null>;
  /** Reserve a grid row for the heat store (false when HeatStoreBox renders null). */
  hasTank: boolean;
  children: ReactNode;
};

/**
 * Plant-schematic grid for the boxes (water rail | data centre | setup / dry cooler / heat store / greenhouse). Boxes place
 * themselves by their `con-box-<panel>` class; `<Connectors>` goes inside as the first child.
 */
export function ConsoleBoard({ boardRef, hasTank, children }: ConsoleBoardProps) {
  return (
    <section ref={boardRef} className={`${s["con-board"]} ${hasTank ? s["con-board-tank"] : ""}`} aria-label="Plant">
      {children}
    </section>
  );
}
