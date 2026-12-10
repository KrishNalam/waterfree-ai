import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { SignOutButton } from "@/components/SignOutButton";
import { createClient } from "@/lib/supabase/server";
import "./globals.css";

export const metadata: Metadata = {
  title: "Greenhouse DC — data-centre heat warms a greenhouse, saves water",
  description: "Waste heat from a data centre warms a greenhouse, cutting its heating and water use.",
};
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: ReactNode }) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return (
    <html lang="en">
      <body>
        <header className="bar">
          <Link href="/">Data-centre heat → greenhouse</Link>
          {user ? (
            <span>
              <span className="muted">{user.email} </span>
              <SignOutButton />
            </span>
          ) : null}
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
