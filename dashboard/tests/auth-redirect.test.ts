import { describe, expect, it } from "vitest";
import { decideRedirect } from "@/lib/auth-redirect";

describe("decideRedirect (AC19)", () => {
  it("sends unauthenticated requests to /login", () => {
    for (const p of ["/", "/sites/demo-a", "/sites/demo-a/runs/abc", "/sites/demo-a/compare/x", "/anything"]) {
      expect(decideRedirect(p, false)).toBe("/login");
    }
  });
  it("lets unauthenticated users reach /login", () => {
    expect(decideRedirect("/login", false)).toBeNull();
  });
  it("lets static assets through without a session", () => {
    expect(decideRedirect("/_next/static/chunks/a.js", false)).toBeNull();
    expect(decideRedirect("/favicon.ico", false)).toBeNull();
    expect(decideRedirect("/logo.png", false)).toBeNull();
  });
  it("lets authenticated users through, and bounces /login to /", () => {
    expect(decideRedirect("/", true)).toBeNull();
    expect(decideRedirect("/sites/demo-a", true)).toBeNull();
    expect(decideRedirect("/login", true)).toBe("/");
  });
});
