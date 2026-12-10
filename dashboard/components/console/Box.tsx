"use client";

import type { KeyboardEvent, ReactNode } from "react";
import s from "./console.module.css";

/** Side-panel keys (ARCH "Console"): one per clickable box. */
export type PanelKey = "water" | "dc" | "setup" | "dry" | "tank" | "gh";

export type BoxProps = {
  panel: PanelKey;
  /** Called with the box's key on click / Enter / Space (the side panels are opened by the page). */
  onOpenPanel?: (key: PanelKey) => void;
  /** Extra class names (e.g. the page's grid-area class). */
  className?: string;
  /** Accessible name (the visible heading is not enough once the box is a button-like element). */
  label: string;
  children: ReactNode;
};

/** Shared focusable box frame: `data-panel`, corner marks, click/Enter/Space -> onOpenPanel. */
export function ConsoleBox({ panel, onOpenPanel, className, label, children }: BoxProps) {
  const open = () => onOpenPanel?.(panel);
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget) return; // keys on nested buttons belong to them
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      open();
    }
  };
  return (
    <div
      className={[s["con-box"], s[`con-box-${panel}`], className].filter(Boolean).join(" ")}
      data-panel={panel}
      tabIndex={0}
      role="group"
      aria-label={label}
      onClick={open}
      onKeyDown={onKeyDown}
    >
      <span className={`${s["con-corner"]} ${s["con-tl"]}`} aria-hidden="true" />
      <span className={`${s["con-corner"]} ${s["con-br"]}`} aria-hidden="true" />
      {children}
    </div>
  );
}
