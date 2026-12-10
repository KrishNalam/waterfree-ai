import { redirect } from "next/navigation";

// Landing = the console mockup (public/console.html). The live backend console is at /live.
export default function HomePage() {
  redirect("/console.html");
}
