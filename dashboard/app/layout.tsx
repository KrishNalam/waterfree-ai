import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Source_Code_Pro } from "next/font/google";
import "./globals.css";

const mono = Source_Code_Pro({ subsets: ["latin"], variable: "--font-report", display: "swap" });

export const metadata: Metadata = {
  title: "Water-Free Computing — data-centre heat grows food, saves water",
  description: "A live simulation: a 1 MW data centre pipes its waste heat into a greenhouse instead of evaporating ~157,000 L of water a week in a cooling tower.",
};
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={mono.variable}>
      <body>
        <main>{children}</main>
      </body>
    </html>
  );
}
