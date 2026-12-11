import { describe, expect, it } from "vitest";
import { isLoopbackHost, publisherRouteAllowed } from "./net-guard";

describe("isLoopbackHost", () => {
  it("accepts loopback hosts with or without a port", () => {
    for (const h of ["localhost", "localhost:3000", "127.0.0.1:3100", "[::1]:3000", "LOCALHOST"]) expect(isLoopbackHost(h), h).toBe(true);
  });
  it("refuses LAN, tunnel and missing hosts", () => {
    for (const h of ["192.168.1.20:8443", "kinetics.example.trycloudflare.com", "localhost.evil.com", "127.0.0.1.nip.io", "", null]) {
      expect(isLoopbackHost(h), String(h)).toBe(false);
    }
  });
});

describe("publisherRouteAllowed", () => {
  it("allows only the publisher's API calls", () => {
    expect(publisherRouteAllowed("POST", "v1/telemetry")).toBe(true);
    expect(publisherRouteAllowed("POST", "v1/sessions")).toBe(true);
    expect(publisherRouteAllowed("POST", "v1/sessions/ses_abc/devices")).toBe(true);
    expect(publisherRouteAllowed("POST", "v1/sessions/ses_abc/end")).toBe(true);
    expect(publisherRouteAllowed("GET", "v1/sessions/ses_abc")).toBe(true);
  });
  it("refuses reads of sessions lists and trajectories, and path tricks", () => {
    for (const [m, p] of [
      ["GET", "v1/sessions"], ["GET", "v1/sessions/ses_abc/trajectory"], ["GET", "health"],
      ["POST", "v1/sessions/../telemetry"], ["DELETE", "v1/sessions/ses_abc"], ["GET", "v1/telemetry"],
    ]) expect(publisherRouteAllowed(m!, p!), `${m} ${p}`).toBe(false);
  });
});
