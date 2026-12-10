import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { decideRedirect, isPublicAsset } from "@/lib/auth-redirect";
import { supabaseEnv } from "@/lib/supabase/env";

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });
  const { url, anonKey } = supabaseEnv();
  const supabase = createServerClient(url, anonKey, {
    // Never let a slow auth/db call hang the request until the platform kills it.
    global: { fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(5000) }) },
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
      },
    },
  });
  // getUser() validates the JWT with the auth server (getSession() would trust the cookie).
  let {
    data: { user },
  } = await supabase.auth.getUser();
  // Hackathon: no login wall; silently sign in as the demo account (cookies land on `response` via setAll).
  const p = request.nextUrl.pathname;
  if (!user && p !== "/login" && p !== "/login/" && !isPublicAsset(p)) {
    const { data } = await supabase.auth.signInWithPassword({ email: "demo-a@example.com", password: "demo-a-password" });
    user = data.user;
  }

  const target = decideRedirect(request.nextUrl.pathname, user !== null);
  if (target) {
    const redirect = NextResponse.redirect(new URL(target, request.url));
    for (const c of response.cookies.getAll()) redirect.cookies.set(c);
    return redirect;
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js)$).*)"],
};
