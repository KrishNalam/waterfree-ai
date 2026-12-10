/**
 * Pure redirect decision for middleware (AC19): every route except /login needs a session.
 * Returns the path to redirect to, or null to continue.
 */
export function isPublicAsset(pathname: string): boolean {
  if (pathname.startsWith("/_next/")) return true;
  if (pathname === "/favicon.ico") return true;
  // static files (have an extension in the last segment), e.g. /logo.png
  const last = pathname.split("/").pop() ?? "";
  return /\.[A-Za-z0-9]+$/.test(last);
}

export function decideRedirect(pathname: string, hasSession: boolean): string | null {
  if (isPublicAsset(pathname)) return null;
  const isLogin = pathname === "/login" || pathname === "/login/";
  if (!hasSession && !isLogin) return "/login";
  if (hasSession && isLogin) return "/";
  return null;
}
