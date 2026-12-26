import { Router, Request, Response } from "express";
import bcrypt from "bcrypt";
import { rateLimit } from "express-rate-limit";
import { formatInTimeZone } from "date-fns-tz";
import { isValidSlackWebhookUrl } from "@zebra/core/server";
import db from "../db/database";
import {
  bumpAdminTokenVersion,
  isAdminRequest,
  isCookieSecure,
  issueAdminCookie,
  requireAdmin,
} from "../middleware/auth";

const router = Router();

// Strict rate limit for auth endpoints to prevent brute-force (per-IP)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // 10 attempts per 15 min per IP
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many login attempts, please try again later." },
});

// Account-level lockout after consecutive failed attempts (IP-independent)
const LOGIN_MAX_FAILURES = 5;
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_BYTES = 72; // bcrypt silently truncates inputs beyond 72 UTF-8 bytes

// Explicit allowlists prevent leaking secrets or writing arbitrary internal DB keys
const PUBLIC_CONFIG_KEYS = new Set([
  "language",
  "timezone",
  "theme",
  "primary_color",
  "font_family",
]);
const ALLOWED_CONFIG_KEYS = new Set([
  ...PUBLIC_CONFIG_KEYS,
  "slack_webhook_url",
]);
const ALLOWED_LANGUAGES = new Set(["ko", "en"]);
const ALLOWED_FONT_FAMILIES = new Set([
  'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"',
  "'Pretendard', sans-serif",
  "'NanumSquareNeo', sans-serif",
  "'Noto Sans KR', sans-serif",
  "'Nanum Myeongjo', serif",
]);
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

// In-memory promise queue serializes async bcrypt checks to eliminate lockout race conditions
let authQueue: Promise<unknown> = Promise.resolve();
function enqueueAuthAttempt<T>(task: () => Promise<T>): Promise<T> {
  const next = authQueue.then(task, task);
  authQueue = next.catch(() => undefined);
  return next;
}

function isValidTimezone(tz: string): boolean {
  try {
    formatInTimeZone(new Date(), tz, "yyyy-MM-dd");
    return true;
  } catch {
    return false;
  }
}

function getLoginFailureState(): { count: number; lockedUntil: number } {
  try {
    const row = db
      .prepare(
        "SELECT value FROM system_settings WHERE key = 'login_failure_state'",
      )
      .get() as { value: string } | undefined;
    if (row) return JSON.parse(row.value);
  } catch {
    /* ignore parse errors */
  }
  return { count: 0, lockedUntil: 0 };
}

function setLoginFailureState(count: number, lockedUntil: number): void {
  const value = JSON.stringify({ count, lockedUntil });
  db.prepare(
    `INSERT INTO system_settings (key, value) VALUES ('login_failure_state', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(value);
}

function resetLoginFailureState(): void {
  setLoginFailureState(0, 0);
}

// Atomic read-modify-write prevents concurrent login failures from bypassing lockout
const recordLoginFailureTx = db.transaction(
  (): {
    locked: boolean;
    remainingMs: number;
    count: number;
  } => {
    const state = getLoginFailureState();
    const newCount = state.count + 1;

    if (newCount >= LOGIN_MAX_FAILURES) {
      const lockedUntil = Date.now() + LOGIN_LOCKOUT_MS;
      setLoginFailureState(newCount, lockedUntil);
      return { locked: true, remainingMs: LOGIN_LOCKOUT_MS, count: newCount };
    }

    setLoginFailureState(newCount, 0);
    return { locked: false, remainingMs: 0, count: newCount };
  },
);

// Atomic lockout check + expired-lockout reset avoids TOCTOU races across attempts
const checkAccountLockedTx = db.transaction(
  (): { locked: boolean; remainingMs: number } => {
    const state = getLoginFailureState();
    if (state.lockedUntil > 0) {
      const remaining = state.lockedUntil - Date.now();
      if (remaining > 0) {
        return { locked: true, remainingMs: remaining };
      }
      resetLoginFailureState();
    }
    return { locked: false, remainingMs: 0 };
  },
);

// 1. Check if admin is set up
router.get("/status", (_req: Request, res: Response) => {
  try {
    const row = db
      .prepare("SELECT value FROM system_settings WHERE key = 'admin_password'")
      .get() as { value: string } | undefined;
    res.json({ isSetup: !!row });
  } catch (err) {
    console.error("[Settings] Failed to check admin status:", err);
    res.status(500).json({ error: "Failed to check admin status" });
  }
});

// 2. Initial Setup (Set Password)
router.post("/setup", authLimiter, async (req: Request, res: Response) => {
  const { password } = req.body ?? {};
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    return res.status(400).json({
      error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters`,
    });
  }
  if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
    return res.status(400).json({
      error: `Password must not exceed ${MAX_PASSWORD_BYTES} bytes`,
    });
  }

  try {
    const row = db
      .prepare("SELECT value FROM system_settings WHERE key = 'admin_password'")
      .get() as { value: string } | undefined;
    if (row) return res.status(400).json({ error: "Admin already set up" });

    const hash = await bcrypt.hash(password, 10);
    db.prepare(
      "INSERT INTO system_settings (key, value) VALUES ('admin_password', ?)",
    ).run(hash);

    db.prepare(
      "INSERT OR IGNORE INTO system_settings (key, value) VALUES ('language', 'ko')",
    ).run();

    res.json({ message: "Admin setup successful" });
  } catch (err) {
    console.error("[Settings] Failed to complete admin setup:", err);
    res.status(500).json({ error: "Failed to complete admin setup" });
  }
});

// 3. Login (serialized to prevent concurrent bcrypt lockout bypass; allows legacy short passwords up to 72 bytes)
router.post("/login", authLimiter, async (req: Request, res: Response) => {
  const { password } = req.body ?? {};
  if (typeof password !== "string" || !password) {
    return res.status(400).json({ error: "Password is required" });
  }
  if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
    return res.status(400).json({
      error: `Password must not exceed ${MAX_PASSWORD_BYTES} bytes`,
    });
  }

  try {
    const result = await enqueueAuthAttempt(async () => {
      const lockStatus = checkAccountLockedTx();
      if (lockStatus.locked) {
        const remainingMin = Math.ceil(lockStatus.remainingMs / 60000);
        return {
          status: 429,
          body: {
            error: `Account locked due to too many failed attempts. Try again in ${remainingMin} minute(s).`,
          },
          issueCookie: false,
        };
      }

      const row = db
        .prepare(
          "SELECT value FROM system_settings WHERE key = 'admin_password'",
        )
        .get() as { value: string } | undefined;
      if (!row) {
        return {
          status: 400,
          body: { error: "Admin not set up yet" },
          issueCookie: false,
        };
      }

      const match = await bcrypt.compare(password, row.value);
      if (!match) {
        const failure = recordLoginFailureTx();
        if (failure.locked) {
          const remainingMin = Math.ceil(failure.remainingMs / 60000);
          return {
            status: 429,
            body: {
              error: `Account locked after ${LOGIN_MAX_FAILURES} failed attempts. Try again in ${remainingMin} minute(s).`,
            },
            issueCookie: false,
          };
        }
        const attemptsLeft = Math.max(0, LOGIN_MAX_FAILURES - failure.count);
        return {
          status: 401,
          body: {
            error: `Incorrect password. ${attemptsLeft} attempt(s) remaining before lockout.`,
          },
          issueCookie: false,
        };
      }

      resetLoginFailureState();
      return {
        status: 200,
        body: { message: "Login successful" },
        issueCookie: true,
      };
    });

    if (result.issueCookie) {
      issueAdminCookie(res);
    }
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error("[Settings] Login failed:", err);
    return res.status(500).json({ error: "Login failed" });
  }
});

// 4. Refresh token (extends session for active users)
router.post("/refresh", requireAdmin, (_req: Request, res: Response) => {
  issueAdminCookie(res);
  res.json({ message: "Token refreshed" });
});

// 4-1. Logout (revokes server-side token version when called by an authenticated admin)
router.post("/logout", (req: Request, res: Response) => {
  try {
    if (isAdminRequest(req)) {
      bumpAdminTokenVersion();
    }
  } catch (err) {
    console.error(
      "[Settings] Failed to bump token version during logout:",
      err,
    );
  }
  res.clearCookie("admin_token", {
    httpOnly: true,
    secure: isCookieSecure(),
    sameSite: "strict",
  });
  res.json({ message: "Logged out successfully" });
});

// 4-2. Change password (Admin only; enforces password policy and lockout state)
router.put(
  "/password",
  requireAdmin,
  authLimiter,
  async (req: Request, res: Response) => {
    const { currentPassword, newPassword } = req.body ?? {};
    if (
      typeof currentPassword !== "string" ||
      typeof newPassword !== "string"
    ) {
      return res
        .status(400)
        .json({ error: "Current password and new password are required" });
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({
        error: `New password must be at least ${MIN_PASSWORD_LENGTH} characters`,
      });
    }
    if (
      Buffer.byteLength(currentPassword, "utf8") > MAX_PASSWORD_BYTES ||
      Buffer.byteLength(newPassword, "utf8") > MAX_PASSWORD_BYTES
    ) {
      return res.status(400).json({
        error: `Password must not exceed ${MAX_PASSWORD_BYTES} bytes`,
      });
    }

    try {
      const outcome = await enqueueAuthAttempt(async () => {
        // Prevent password-change endpoint from bypassing account lockout
        const lockStatus = checkAccountLockedTx();
        if (lockStatus.locked) {
          const remainingMin = Math.ceil(lockStatus.remainingMs / 60000);
          return {
            status: 429,
            body: {
              error: `Account locked due to too many failed attempts. Try again in ${remainingMin} minute(s).`,
            },
            newVersion: null as number | null,
          };
        }

        const row = db
          .prepare(
            "SELECT value FROM system_settings WHERE key = 'admin_password'",
          )
          .get() as { value: string } | undefined;
        if (!row) {
          return {
            status: 400,
            body: { error: "Admin not set up yet" },
            newVersion: null as number | null,
          };
        }

        const match = await bcrypt.compare(currentPassword, row.value);
        if (!match) {
          const failure = recordLoginFailureTx();
          if (failure.locked) {
            const remainingMin = Math.ceil(failure.remainingMs / 60000);
            return {
              status: 429,
              body: {
                error: `Account locked after ${LOGIN_MAX_FAILURES} failed attempts. Try again in ${remainingMin} minute(s).`,
              },
              newVersion: null as number | null,
            };
          }
          return {
            status: 401,
            body: { error: "Current password is incorrect" },
            newVersion: null as number | null,
          };
        }

        const hash = await bcrypt.hash(newPassword, 10);
        db.prepare(
          "UPDATE system_settings SET value = ? WHERE key = 'admin_password'",
        ).run(hash);
        resetLoginFailureState();

        // Revoke all previously issued tokens and issue a fresh cookie with the new version
        const newVersion = bumpAdminTokenVersion();
        return {
          status: 200,
          body: { message: "Password changed successfully" },
          newVersion,
        };
      });

      if (outcome.newVersion !== null) {
        issueAdminCookie(res, outcome.newVersion);
      }
      return res.status(outcome.status).json(outcome.body);
    } catch (err) {
      console.error("[Settings] Failed to change password:", err);
      return res.status(500).json({ error: "Failed to change password" });
    }
  },
);

// 5. Get general settings (only safe UI keys are public; secrets require admin auth)
router.get("/config", (req: Request, res: Response) => {
  try {
    const isAdmin = isAdminRequest(req);
    const allowedKeys = isAdmin ? ALLOWED_CONFIG_KEYS : PUBLIC_CONFIG_KEYS;
    const rows = db.prepare("SELECT key, value FROM system_settings").all() as {
      key: string;
      value: string;
    }[];

    const config: Record<string, string> = {};
    for (const row of rows) {
      if (allowedKeys.has(row.key)) {
        config[row.key] = row.value;
      }
    }

    if (!config.language) config.language = "ko";

    res.json(config);
  } catch (err) {
    console.error("[Settings] Failed to load settings:", err);
    res.status(500).json({ error: "Failed to load settings" });
  }
});

// 6. Update settings (Admin only, strict key and value validation)
router.put("/config", requireAdmin, (req: Request, res: Response) => {
  const updates = req.body;
  if (!updates || typeof updates !== "object" || Array.isArray(updates)) {
    return res.status(400).json({ error: "Invalid settings payload" });
  }

  const entries = Object.entries(updates as Record<string, unknown>).filter(
    ([key]) => ALLOWED_CONFIG_KEYS.has(key),
  );
  if (entries.length === 0) {
    return res.json({ message: "No updates provided" });
  }

  // Validate all config values before persisting to DB
  for (const [key, rawValue] of entries) {
    const value = String(rawValue ?? "").trim();
    if (
      key === "slack_webhook_url" &&
      value &&
      !isValidSlackWebhookUrl(value)
    ) {
      return res.status(400).json({
        error:
          "Slack webhook URL must start with https://hooks.slack.com/services/",
      });
    }
    if (key === "primary_color" && value && !HEX_COLOR_REGEX.test(value)) {
      return res.status(400).json({ error: "Invalid primary color format" });
    }
    if (key === "theme" && value && value !== "light" && value !== "dark") {
      return res.status(400).json({ error: "Invalid theme value" });
    }
    if (key === "language" && (!value || !ALLOWED_LANGUAGES.has(value))) {
      return res.status(400).json({ error: "Invalid language value" });
    }
    if (key === "timezone" && (!value || !isValidTimezone(value))) {
      return res.status(400).json({ error: "Invalid timezone value" });
    }
    if (key === "font_family" && value && !ALLOWED_FONT_FAMILIES.has(value)) {
      return res.status(400).json({ error: "Invalid font family value" });
    }
  }

  try {
    const stmt = db.prepare(`
      INSERT INTO system_settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);

    const upsertMany = db.transaction((items: [string, unknown][]) => {
      for (const [key, value] of items) {
        stmt.run(key, String(value ?? "").trim());
      }
    });
    upsertMany(entries);

    res.json({ message: "Settings updated successfully" });
  } catch (err) {
    console.error("[Settings] Failed to update settings:", err);
    res.status(500).json({ error: "Failed to update settings" });
  }
});

export default router;
