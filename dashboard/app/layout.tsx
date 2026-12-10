import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Source_Code_Pro } from "next/font/google";
import "./globals.css";

const mono = Source_Code_Pro({ subsets: ["latin"], variable: "--font-report", display: "swap" });

export const metadata: Metadata = {
  title: "Greenhouse DC — data-centre heat warms a greenhouse, saves water",
  description: "Waste heat from a data centre warms a greenhouse, cutting its heating and water use.",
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
