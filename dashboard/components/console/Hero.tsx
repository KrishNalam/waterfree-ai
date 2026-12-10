import s from "./ConsolePage.module.css";

const BATHTUB_L = 150;

/** Hero band: the pitch line and the big live water counter (saved with the fix, evaporated without it). */
export function Hero({ waterL, fixOn }: { waterL: number | null; fixOn: boolean }) {
  return (
    <section className={s["con-hero"]}>
      <p className={s["con-hero-line"]}>
        Data centres evaporate millions of litres of water. We give the heat to a greenhouse instead.
      </p>
      {waterL !== null ? (
        <p className={`${s["con-hero-count"]} ${fixOn ? "" : s["con-hero-bad"]}`} data-testid="hero-water">
          💧 {Math.round(waterL).toLocaleString("en-US")} L {fixOn ? "saved" : "evaporated"} · 🛁{" "}
          {Math.round(waterL / BATHTUB_L).toLocaleString("en-US")} bathtubs
        </p>
      ) : null}
    </section>
  );
}
