import { describe, it, expect } from "vitest";
import type { Request } from "express";
import {
  isCorsOriginAllowed,
  createCorsDelegate,
  parseAllowedOrigins,
} from "../cors";

function makeMockRequest(
  headers: Record<string, string | undefined>,
  protocol = "https",
): Request {
  const lowerHeaders = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return {
    protocol,
    header(name: string) {
      return lowerHeaders[name.toLowerCase()];
    },
  } as unknown as Request;
}

describe("BigStone CORS origin validation", () => {
  const defaultAllowed = ["http://localhost:5173"];

  it("allows same-origin requests behind a reverse proxy without CORS_ORIGIN", () => {
    expect(
      isCorsOriginAllowed(
        "https://todo.example.com",
        "todo.example.com",
        defaultAllowed,
      ),
    ).toBe(true);
  });

  it("enforces scheme equality to block http->https downgrade CORS", () => {
    expect(
      isCorsOriginAllowed(
        "http://todo.example.com",
        "todo.example.com",
        defaultAllowed,
        { requestProtocol: "https:" },
      ),
    ).toBe(false);

    expect(
      isCorsOriginAllowed(
        "https://todo.example.com",
        "todo.example.com",
        defaultAllowed,
        { requestProtocol: "https:" },
      ),
    ).toBe(true);
  });

  it("allows explicitly configured origins and blocks untrusted cross-origin requests", () => {
    expect(
      isCorsOriginAllowed(
        "http://localhost:5173",
        "localhost:3001",
        defaultAllowed,
      ),
    ).toBe(true);
    expect(
      isCorsOriginAllowed(
        "https://evil.example.com",
        "todo.example.com",
        defaultAllowed,
      ),
    ).toBe(false);
  });

  it("ignores spoofed X-Forwarded-Host when trustProxy is disabled", () => {
    const delegate = createCorsDelegate(defaultAllowed, { trustProxy: false });
    const req = makeMockRequest(
      {
        Origin: "https://spoofed.example.com",
        Host: "todo.example.com",
        "X-Forwarded-Host": "spoofed.example.com",
        "X-Forwarded-Proto": "https",
      },
      "https",
    );

    let resultOrigin: boolean | undefined;
    delegate(req, (_err, opts) => {
      resultOrigin = opts?.origin as boolean | undefined;
    });
    expect(resultOrigin).toBe(false);
  });

  it("honors X-Forwarded-Host and X-Forwarded-Proto when trustProxy is enabled", () => {
    const delegate = createCorsDelegate(defaultAllowed, { trustProxy: true });
    const req = makeMockRequest(
      {
        Origin: "https://proxy.example.com",
        Host: "localhost:3001",
        "X-Forwarded-Host": "proxy.example.com",
        "X-Forwarded-Proto": "https",
      },
      "http",
    );

    let resultOrigin: boolean | undefined;
    delegate(req, (_err, opts) => {
      resultOrigin = opts?.origin as boolean | undefined;
    });
    expect(resultOrigin).toBe(true);
  });

  it("parses comma-separated origins stripping trailing slashes", () => {
    expect(
      parseAllowedOrigins("https://a.example.com/, http://localhost:5173/"),
    ).toEqual(["https://a.example.com", "http://localhost:5173"]);
  });
});
