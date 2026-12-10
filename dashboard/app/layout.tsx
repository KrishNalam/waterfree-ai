import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Greenhouse DC — data-centre heat warms a greenhouse, saves water",
  description: "Waste heat from a data centre warms a greenhouse, cutting its heating and water use.",
};
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="bar">
          <Link href="/">Data-centre heat → greenhouse</Link>
        </header>
        <p className="muted" style={{ padding: "0.5rem 1rem", margin: 0 }}>
          A 1 MW data centre pipes its waste heat into a greenhouse instead of a water-evaporating cooling tower. Start a run (try &apos;all three&apos; to compare controllers) and watch litres of water saved.
        </p>
        <main>{children}</main>
      </body>
    </html>
  );
}
