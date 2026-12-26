import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import os from "os";
import fs from "fs";
import path from "path";
import http from "http";
import express, { Request, Response, NextFunction } from "express";
import cookieParser from "cookie-parser";
import { AppError } from "@zebra/core/server";
import type Database from "better-sqlite3";

const tempUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "bigstone-test-"));

// Isolate integration tests on an in-memory SQLite DB and temporary uploads directory
process.env.DB_PATH = ":memory:";
process.env.UPLOAD_DIR = tempUploadDir;
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "integration-test-jwt-secret-key-at-least-32-chars";

let server: http.Server;
let baseUrl: string;
let db: Database.Database;
let authCookie = "";

function extractCookieHeader(res: globalThis.Response): string {
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) return "";
  return setCookie.split(";")[0] ?? "";
}

async function apiFetch(
  route: string,
  init: RequestInit = {},
  cookie = authCookie,
) {
  const headers = new Headers(init.headers);
  if (cookie) headers.set("Cookie", cookie);
  return fetch(`${baseUrl}${route}`, { ...init, headers });
}

describe("BigStone server route integration tests", () => {
  beforeAll(async () => {
    const dbMod = await import("../../db/database");
    db = dbMod.default;
    const settingsRouter = (await import("../settings")).default;
    const todosRouter = (await import("../todos")).default;
    const attachmentsRouter = (await import("../attachments")).default;
    const retrospectivesRouter = (await import("../retrospectives")).default;

    const app = express();
    app.use(cookieParser());
    app.use(express.json({ limit: "1mb" }));
    app.use("/api/todos/attachments", attachmentsRouter);
    app.use("/api/todos", todosRouter);
    app.use("/api/settings", settingsRouter);
    app.use("/api/retrospectives", retrospectivesRouter);
    app.use(
      (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
        if (err instanceof AppError) {
          return res.status(err.statusCode).json({ error: err.message });
        }
        return res.status(500).json({ error: "Internal server error" });
      },
    );

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr === "object") {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    // Complete initial setup and login once to establish an admin session
    const setupRes = await fetch(`${baseUrl}/api/settings/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "StrongPassword123!" }),
    });
    expect(setupRes.status).toBe(200);

    const loginRes = await fetch(`${baseUrl}/api/settings/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "StrongPassword123!" }),
    });
    expect(loginRes.status).toBe(200);
    authCookie = extractCookieHeader(loginRes);
    expect(authCookie).toContain("admin_token=");
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      db.close();
    } catch {
      /* ignore */
    }
    fs.rmSync(tempUploadDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    // Keep admin_password and token_version intact while clearing task & retrospective fixtures
    db.exec(
      "DELETE FROM todo_attachments; DELETE FROM todos; DELETE FROM todo_groups; DELETE FROM retrospectives;",
    );
    db.prepare(
      "DELETE FROM system_settings WHERE key IN ('login_failure_state', 'timezone', 'language', 'slack_webhook_url', 'font_family')",
    ).run();
  });

  describe("Settings validation, lockout, and token version revocation", () => {
    it("rejects invalid config values and accepts valid settings", async () => {
      const badTz = await apiFetch("/api/settings/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timezone: "Invalid/Zone_XYZ" }),
      });
      expect(badTz.status).toBe(400);

      const badLang = await apiFetch("/api/settings/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ language: "fr" }),
      });
      expect(badLang.status).toBe(400);

      const badFont = await apiFetch("/api/settings/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ font_family: "'Comic Sans MS', cursive" }),
      });
      expect(badFont.status).toBe(400);

      const badWebhook = await apiFetch("/api/settings/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slack_webhook_url: "https://evil.example.com/services/1/2/3",
        }),
      });
      expect(badWebhook.status).toBe(400);

      const okRes = await apiFetch("/api/settings/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          timezone: "Asia/Seoul",
          language: "en",
          font_family: "'Pretendard', sans-serif",
          slack_webhook_url:
            "https://hooks.slack.com/services/T00000000/B00000000/XXXX",
        }),
      });
      expect(okRes.status).toBe(200);
    });

    it("enforces password length/byte policy and revokes old tokens on logout", async () => {
      const shortPw = await apiFetch("/api/settings/password", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword: "StrongPassword123!",
          newPassword: "short",
        }),
      });
      expect(shortPw.status).toBe(400);

      const longPw = await apiFetch("/api/settings/password", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword: "StrongPassword123!",
          newPassword: "a".repeat(73),
        }),
      });
      expect(longPw.status).toBe(400);

      // Logout must bump token_version so replaying the old cookie fails with 401
      const oldCookie = authCookie;
      const logoutRes = await apiFetch("/api/settings/logout", {
        method: "POST",
      });
      expect(logoutRes.status).toBe(200);

      const replayRes = await apiFetch("/api/todos", {}, oldCookie);
      expect(replayRes.status).toBe(401);

      // Re-authenticate for subsequent tests
      const loginRes = await fetch(`${baseUrl}/api/settings/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "StrongPassword123!" }),
      });
      expect(loginRes.status).toBe(200);
      authCookie = extractCookieHeader(loginRes);
    });

    it("locks account after 5 serialized failed password attempts", async () => {
      // Send 6 concurrent wrong attempts; serialization guarantees lockout triggers cleanly at 5
      const attempts = await Promise.all(
        Array.from({ length: 6 }, () =>
          fetch(`${baseUrl}/api/settings/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password: "WrongPassword!" }),
          }),
        ),
      );
      const statuses = attempts.map((r) => r.status);
      expect(statuses.filter((s) => s === 401)).toHaveLength(4);
      expect(statuses.filter((s) => s === 429)).toHaveLength(2);
    });
  });

  describe("Todos CRUD, recurring rollback, notificationMinutesBefore, and complete-virtual", () => {
    it("creates todo with clean response, updates notificationMinutesBefore, and supports copy-to-today fallback", async () => {
      const badDateRes = await apiFetch("/api/todos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Bad date", dueDate: "2026-02-30" }),
      });
      expect(badDateRes.status).toBe(400);

      const createRes = await apiFetch("/api/todos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Important Stone",
          dueDate: "2026-06-01",
          priority: "HIGH",
          notification: { minutesBefore: 15 },
          extraInjectedField: "should-not-echo",
        }),
      });
      expect(createRes.status).toBe(200);
      const created = (await createRes.json()) as Record<string, unknown>;
      expect(created.extraInjectedField).toBeUndefined();
      expect(created.id).toBeTruthy();

      // Update notificationMinutesBefore and verify it persists in GET /
      const updateRes = await apiFetch(`/api/todos/${created.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notification: { minutesBefore: 45 } }),
      });
      expect(updateRes.status).toBe(200);

      const listRes = await apiFetch("/api/todos");
      expect(listRes.status).toBe(200);
      const list = (await listRes.json()) as Array<{
        id: string;
        notification?: { minutesBefore: number };
      }>;
      expect(list[0]?.notification?.minutesBefore).toBe(45);

      // Copy-to-today handles invalid DB timezone safely with Asia/Seoul fallback
      db.prepare(
        "INSERT OR REPLACE INTO system_settings (key, value) VALUES ('timezone', 'Broken/Timezone')",
      ).run();
      const copyRes = await apiFetch(`/api/todos/${created.id}/copy-to-today`, {
        method: "POST",
      });
      expect(copyRes.status).toBe(200);
    });

    it("restricts DONE -> TODO rollback deletion strictly before any later DONE instance", async () => {
      // Create daily recurring task on 2026-06-01
      const createRes = await apiFetch("/api/todos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Daily Habit",
          dueDate: "2026-06-01",
          recurring: { type: "DAILY" },
        }),
      });
      const created = (await createRes.json()) as {
        id: string;
        groupId: string;
      };

      // Complete June 1 -> spawns June 2 (TODO)
      await apiFetch(`/api/todos/${created.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "DONE",
          completedAt: "2026-06-01T10:00:00.000Z",
        }),
      });

      // Complete virtual June 3 -> inserts June 3 (DONE) and June 4 (TODO)
      const virtualRes = await apiFetch(
        `/api/todos/${created.id}/complete-virtual`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetDate: "2026-06-03" }),
        },
      );
      expect(virtualRes.status).toBe(200);

      // Rollback June 1 from DONE -> TODO: must delete June 2 (TODO) but preserve June 3 (DONE) and June 4 (TODO)!
      const rollbackRes = await apiFetch(`/api/todos/${created.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "TODO", completedAt: null }),
      });
      expect(rollbackRes.status).toBe(200);

      const remaining = db
        .prepare(
          "SELECT dueDate, status FROM todos WHERE groupId = ? ORDER BY dueDate ASC",
        )
        .all(created.groupId) as Array<{ dueDate: string; status: string }>;
      expect(remaining).toEqual([
        { dueDate: "2026-06-01", status: "TODO" },
        { dueDate: "2026-06-03", status: "DONE" },
        { dueDate: "2026-06-04", status: "TODO" },
      ]);
    });

    it("deletes future spawned TODO instances when a recurring task is pinned", async () => {
      const createRes = await apiFetch("/api/todos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Recurring to Pin",
          dueDate: "2026-06-01",
          recurring: { type: "DAILY" },
        }),
      });
      const created = (await createRes.json()) as {
        id: string;
        groupId: string;
      };

      // Complete June 1 to spawn June 2 (TODO)
      await apiFetch(`/api/todos/${created.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "DONE" }),
      });

      // Pin the task: must clear future TODO instances
      const pinRes = await apiFetch(`/api/todos/${created.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isPinned: true }),
      });
      expect(pinRes.status).toBe(200);

      const remaining = db
        .prepare("SELECT dueDate FROM todos WHERE groupId = ?")
        .all(created.groupId) as Array<{ dueDate: string }>;
      expect(remaining).toEqual([{ dueDate: "2026-06-01" }]);
    });

    it("validates alignment and enforces endDate/endOccurrences in complete-virtual", async () => {
      // Weekly on Mondays only (day 1), limited to 2 occurrences and endDate 2026-06-15
      const createRes = await apiFetch("/api/todos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Monday Sync",
          dueDate: "2026-06-01", // Monday
          recurring: {
            type: "WEEKLY",
            weeklyDays: [1],
            endOption: "OCCURRENCES",
            endOccurrences: 2,
          },
        }),
      });
      const created = (await createRes.json()) as {
        id: string;
        groupId: string;
      };

      // Tuesday (2026-06-02) is misaligned with Monday-only recurrence -> 400
      const misalignedRes = await apiFetch(
        `/api/todos/${created.id}/complete-virtual`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetDate: "2026-06-02" }),
        },
      );
      expect(misalignedRes.status).toBe(400);

      // 3rd Monday (2026-06-15) exceeds endOccurrences=2 -> 400
      const exceedsOccurrencesRes = await apiFetch(
        `/api/todos/${created.id}/complete-virtual`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetDate: "2026-06-15" }),
        },
      );
      expect(exceedsOccurrencesRes.status).toBe(400);

      // 2nd Monday (2026-06-08) is valid and must NOT spawn a 3rd occurrence
      const validRes = await apiFetch(
        `/api/todos/${created.id}/complete-virtual`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetDate: "2026-06-08" }),
        },
      );
      expect(validRes.status).toBe(200);

      const rows = db
        .prepare(
          "SELECT dueDate, status FROM todos WHERE groupId = ? ORDER BY dueDate ASC",
        )
        .all(created.groupId) as Array<{ dueDate: string; status: string }>;
      expect(rows).toEqual([
        { dueDate: "2026-06-01", status: "TODO" },
        { dueDate: "2026-06-08", status: "DONE" },
      ]);
    });
  });

  describe("Attachments security checks (groupId pre-check & dangerous extension block)", () => {
    it("rejects unknown groupId before upload and blocks dangerous executable/HTML/SVG extensions", async () => {
      const formMissingGroup = new FormData();
      formMissingGroup.append(
        "file",
        new Blob(["hello"], { type: "text/plain" }),
        "note.txt",
      );
      const missingRes = await apiFetch("/api/todos/attachments/nonexistent", {
        method: "POST",
        body: formMissingGroup,
      });
      expect(missingRes.status).toBe(404);

      const createRes = await apiFetch("/api/todos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Attachment Host",
          dueDate: "2026-06-01",
        }),
      });
      const created = (await createRes.json()) as { groupId: string };

      for (const dangerousName of [
        "xss.html",
        "vector.svg",
        "payload.js",
        "run.sh",
      ]) {
        const fd = new FormData();
        fd.append(
          "file",
          new Blob(["bad"], { type: "text/plain" }),
          dangerousName,
        );
        const res = await apiFetch(
          `/api/todos/attachments/${created.groupId}`,
          {
            method: "POST",
            body: fd,
          },
        );
        expect(res.status).toBe(400);
      }

      // Safe text file uploads, downloads with nosniff, and appears in batched GET /api/todos
      const safeFd = new FormData();
      safeFd.append(
        "file",
        new Blob(["clean content"], { type: "text/plain" }),
        "report.txt",
      );
      const uploadRes = await apiFetch(
        `/api/todos/attachments/${created.groupId}`,
        {
          method: "POST",
          body: safeFd,
        },
      );
      expect(uploadRes.status).toBe(201);
      const uploaded = (await uploadRes.json()) as {
        id: string;
        originalName: string;
      };
      expect(uploaded.originalName).toBe("report.txt");

      const dlRes = await apiFetch(
        `/api/todos/attachments/${uploaded.id}/download`,
      );
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers.get("x-content-type-options")).toBe("nosniff");
    });
  });

  describe("Retrospectives validation and timezone-aware pinned summary", () => {
    it("validates retrospective inputs and uses configured timezone for pinned completedAt", async () => {
      const badDate = await apiFetch("/api/retrospectives", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          periodStart: "not-a-date",
          periodEnd: "2026-06-07",
        }),
      });
      expect(badDate.status).toBe(400);

      const badText = await apiFetch("/api/retrospectives", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          periodStart: "2026-06-01",
          periodEnd: "2026-06-07",
          keepText: 12345,
        }),
      });
      expect(badText.status).toBe(400);

      // Configure Asia/Seoul (UTC+9)
      await apiFetch("/api/settings/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timezone: "Asia/Seoul" }),
      });

      // Pinned task started May 20, completed at 2026-06-01T16:30:00Z (= 2026-06-02 01:30 KST)
      const pinRes = await apiFetch("/api/todos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Midnight KST Pinned Task",
          dueDate: "2026-05-20",
          isPinned: true,
        }),
      });
      const pinTodo = (await pinRes.json()) as { id: string };
      await apiFetch(`/api/todos/${pinTodo.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "DONE",
          completedAt: "2026-06-01T16:30:00.000Z",
        }),
      });

      // Must appear in 2026-06-02 KST summary and NOT in 2026-06-01 KST summary
      const june1Res = await apiFetch(
        "/api/retrospectives/summary/tasks?start=2026-06-01&end=2026-06-01",
      );
      const june1 = (await june1Res.json()) as { total: number };
      expect(june1.total).toBe(0);

      const june2Res = await apiFetch(
        "/api/retrospectives/summary/tasks?start=2026-06-02&end=2026-06-02",
      );
      const june2 = (await june2Res.json()) as {
        total: number;
        completed: number;
      };
      expect(june2.total).toBe(1);
      expect(june2.completed).toBe(1);
    });
  });
});
