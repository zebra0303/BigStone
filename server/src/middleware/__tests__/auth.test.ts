import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  type Mock,
} from "vitest";
import type { Request, Response } from "express";
import jwt from "jsonwebtoken";

let mockTokenVersion: string | null = "1";

// Mock the db module to avoid SQLite dependency in unit tests
vi.mock("../../db/database", () => ({
  default: {
    prepare: () => ({
      get: () =>
        mockTokenVersion !== null ? { value: mockTokenVersion } : undefined,
      all: () => [],
      run: () => ({}),
    }),
    exec: () => {},
    pragma: () => {},
  },
}));

// Import after mocking
import {
  requireAdmin,
  isAdminRequest,
  isCookieSecure,
  JWT_SECRET,
} from "../auth";

// Helper to create mock Express objects
function createMockReqRes(
  authHeader?: string,
  cookies: Record<string, string> = {},
) {
  const req = {
    headers: {
      authorization: authHeader,
    },
    cookies,
  } as unknown as Request;

  interface MockResponse {
    statusCode: number;
    body: Record<string, string>;
    status(code: number): MockResponse;
    json(data: Record<string, string>): MockResponse;
    cookie: Mock;
  }

  const res: MockResponse = {
    statusCode: 200,
    body: {},
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(data: Record<string, string>) {
      this.body = data;
      return this;
    },
    cookie: vi.fn(),
  };

  const next = vi.fn();
  return { req, res: res as unknown as Response & MockResponse, next };
}

describe("requireAdmin middleware", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    mockTokenVersion = "1";
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("should reject request without authorization header", () => {
    const { req, res, next } = createMockReqRes();
    requireAdmin(req, res, next);
    expect(res.statusCode).toBe(401);
    expect(res.body.error).toContain("No token provided");
    expect(next).not.toHaveBeenCalled();
  });

  it("should reject request without Bearer prefix", () => {
    const { req, res, next } = createMockReqRes("Token abc123");
    requireAdmin(req, res, next);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("should reject invalid JWT token", () => {
    const { req, res, next } = createMockReqRes("Bearer invalid.token.here");
    requireAdmin(req, res, next);
    expect(res.statusCode).toBe(401);
    expect(res.body.error).toContain("Invalid or expired");
    expect(next).not.toHaveBeenCalled();
  });

  it("should reject expired token", () => {
    const expiredToken = jwt.sign({ role: "admin", ver: 1 }, JWT_SECRET, {
      expiresIn: "0s",
    });
    const { req, res, next } = createMockReqRes(`Bearer ${expiredToken}`);

    requireAdmin(req, res, next);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("should accept valid versioned token and call next()", () => {
    const validToken = jwt.sign({ role: "admin", ver: 1 }, JWT_SECRET, {
      expiresIn: "1h",
    });
    const { req, res, next } = createMockReqRes(`Bearer ${validToken}`);
    requireAdmin(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
  });

  it("should reject legacy unversioned token missing ver claim", () => {
    const legacyToken = jwt.sign({ role: "admin" }, JWT_SECRET, {
      expiresIn: "1h",
    });
    const { req, res, next } = createMockReqRes(`Bearer ${legacyToken}`);
    requireAdmin(req, res, next);
    expect(res.statusCode).toBe(401);
    expect(res.body.error).toContain("revoked");
    expect(next).not.toHaveBeenCalled();
    expect(isAdminRequest(req)).toBe(false);
  });

  it("should reject token with mismatched token version", () => {
    mockTokenVersion = "2";
    const staleToken = jwt.sign({ role: "admin", ver: 1 }, JWT_SECRET, {
      expiresIn: "1h",
    });
    const { req, res, next } = createMockReqRes(`Bearer ${staleToken}`);
    requireAdmin(req, res, next);
    expect(res.statusCode).toBe(401);
    expect(res.body.error).toContain("revoked");
    expect(next).not.toHaveBeenCalled();
    expect(isAdminRequest(req)).toBe(false);
  });

  it("should reject token signed with wrong secret", () => {
    const wrongToken = jwt.sign({ role: "admin", ver: 1 }, "wrong_secret_key", {
      expiresIn: "1h",
    });
    const { req, res, next } = createMockReqRes(`Bearer ${wrongToken}`);
    requireAdmin(req, res, next);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("should accept valid cookie token and renew the admin_token cookie", () => {
    const validToken = jwt.sign({ role: "admin", ver: 1 }, JWT_SECRET, {
      expiresIn: "1h",
    });
    const { req, res, next } = createMockReqRes(undefined, {
      admin_token: validToken,
    });
    requireAdmin(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(isAdminRequest(req)).toBe(true);
    expect(res.cookie).toHaveBeenCalledWith(
      "admin_token",
      expect.any(String),
      expect.objectContaining({
        httpOnly: true,
        sameSite: "strict",
        maxAge: 7 * 24 * 60 * 60 * 1000,
      }),
    );
  });

  it("should reject valid JWT that does not carry role=admin", () => {
    const guestToken = jwt.sign({ role: "guest", ver: 1 }, JWT_SECRET, {
      expiresIn: "1h",
    });
    const { req, res, next } = createMockReqRes(`Bearer ${guestToken}`);
    requireAdmin(req, res, next);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("should derive cookie Secure flag from NODE_ENV and COOKIE_SECURE", () => {
    delete process.env.COOKIE_SECURE;
    process.env.NODE_ENV = "production";
    expect(isCookieSecure()).toBe(true);

    process.env.COOKIE_SECURE = "false";
    expect(isCookieSecure()).toBe(false);

    process.env.NODE_ENV = "development";
    process.env.COOKIE_SECURE = "true";
    expect(isCookieSecure()).toBe(true);

    delete process.env.COOKIE_SECURE;
    expect(isCookieSecure()).toBe(false);
  });
});
