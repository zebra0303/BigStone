import { Router, Request, Response } from "express";
import { formatInTimeZone } from "date-fns-tz";
import db from "../db/database";
import { v7 as uuidv7 } from "uuid";
import { requireAdmin } from "../middleware/auth";

const router = Router();
const DATE_STR_REGEX = /^\d{4}-\d{2}-\d{2}$/;

interface RetrospectiveRow {
  id: string;
  periodStart: string;
  periodEnd: string;
  keepText: string;
  problemText: string;
  tryText: string;
  createdAt: string;
  updatedAt: string;
}

interface SummaryTaskRow {
  id: string;
  dueDate: string;
  status: string;
  completedAt: string | null;
  title: string;
  priority: string | null;
  isImportant: number;
  isPinned: number;
  isCopied: number;
}

function isValidDateStr(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_STR_REGEX.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const parsed = new Date(y, m - 1, d);
  return (
    parsed.getFullYear() === y &&
    parsed.getMonth() === m - 1 &&
    parsed.getDate() === d
  );
}

function getSafeTimezone(): string {
  try {
    const row = db
      .prepare("SELECT value FROM system_settings WHERE key = 'timezone'")
      .get() as { value: string } | undefined;
    const tz = row?.value || "Asia/Seoul";
    formatInTimeZone(new Date(), tz, "yyyy-MM-dd");
    return tz;
  } catch {
    return "Asia/Seoul";
  }
}

// Protect all retrospective endpoints including private GET/summary routes
router.use(requireAdmin);

// Get all retrospectives (newest first)
router.get("/", (_req: Request, res: Response) => {
  try {
    const rows = db
      .prepare("SELECT * FROM retrospectives ORDER BY periodEnd DESC")
      .all() as RetrospectiveRow[];
    res.json(rows);
  } catch (err) {
    console.error("[Retrospectives] Failed to fetch retrospectives:", err);
    res.status(500).json({ error: "Failed to fetch retrospectives" });
  }
});

// Register static /summary/tasks BEFORE parameterized /:id route
router.get("/summary/tasks", (req: Request, res: Response) => {
  const { start, end } = req.query;
  if (!isValidDateStr(start) || !isValidDateStr(end)) {
    return res.status(400).json({
      error: "Valid start and end (YYYY-MM-DD) query params required",
    });
  }

  try {
    const timezone = getSafeTimezone();
    const candidates = db
      .prepare(
        `SELECT t.id, t.dueDate, t.status, t.completedAt,
                g.title, g.priority, g.isImportant, g.isPinned, g.isCopied
         FROM todos t
         JOIN todo_groups g ON t.groupId = g.id
         WHERE (t.dueDate >= ? AND t.dueDate <= ?)
            OR (g.isPinned = 1 AND t.completedAt IS NOT NULL)
         ORDER BY t.dueDate ASC`,
      )
      .all(start, end) as SummaryTaskRow[];

    // Evaluate pinned tasks' completedAt in the user's configured timezone instead of raw UTC substring
    const tasks = candidates.filter((row) => {
      if (row.dueDate >= start && row.dueDate <= end) return true;
      if (row.isPinned && row.completedAt) {
        const parsed = new Date(row.completedAt);
        if (!Number.isNaN(parsed.getTime())) {
          const completedLocalDate = formatInTimeZone(
            parsed,
            timezone,
            "yyyy-MM-dd",
          );
          return completedLocalDate >= start && completedLocalDate <= end;
        }
      }
      return false;
    });

    const summary = {
      total: tasks.length,
      completed: tasks.filter((t) => t.status === "DONE").length,
      incomplete: tasks.filter((t) => t.status !== "DONE").length,
      tasks: tasks.map((t) => ({
        id: t.id,
        title: t.title,
        dueDate: t.dueDate,
        status: t.status,
        priority: t.priority || (t.isImportant ? "HIGH" : "MEDIUM"),
        completedAt: t.completedAt,
        isPinned: Boolean(t.isPinned),
        isCopied: Boolean(t.isCopied),
      })),
    };

    res.json(summary);
  } catch (err) {
    console.error("[Retrospectives] Failed to fetch task summary:", err);
    res.status(500).json({ error: "Failed to fetch task summary" });
  }
});

// Get a single retrospective by id
router.get("/:id", (req: Request, res: Response) => {
  try {
    const row = db
      .prepare("SELECT * FROM retrospectives WHERE id = ?")
      .get(req.params.id) as RetrospectiveRow | undefined;
    if (!row) return res.status(404).json({ error: "Retrospective not found" });
    res.json(row);
  } catch (err) {
    console.error("[Retrospectives] Failed to fetch retrospective:", err);
    res.status(500).json({ error: "Failed to fetch retrospective" });
  }
});

// Create a new retrospective
router.post("/", (req: Request, res: Response) => {
  const { periodStart, periodEnd, keepText, problemText, tryText } =
    req.body ?? {};

  if (!isValidDateStr(periodStart) || !isValidDateStr(periodEnd)) {
    return res.status(400).json({
      error: "Valid periodStart and periodEnd (YYYY-MM-DD) are required",
    });
  }
  if (
    (keepText !== undefined && typeof keepText !== "string") ||
    (problemText !== undefined && typeof problemText !== "string") ||
    (tryText !== undefined && typeof tryText !== "string")
  ) {
    return res
      .status(400)
      .json({ error: "keepText, problemText, and tryText must be strings" });
  }

  try {
    const id = uuidv7();
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO retrospectives (id, periodStart, periodEnd, keepText, problemText, tryText, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      periodStart,
      periodEnd,
      keepText ?? "",
      problemText ?? "",
      tryText ?? "",
      now,
      now,
    );

    res.json({
      id,
      periodStart,
      periodEnd,
      keepText: keepText ?? "",
      problemText: problemText ?? "",
      tryText: tryText ?? "",
      createdAt: now,
      updatedAt: now,
    });
  } catch (err) {
    console.error("[Retrospectives] Failed to create retrospective:", err);
    res.status(500).json({ error: "Failed to create retrospective" });
  }
});

// Update a retrospective
router.put("/:id", (req: Request, res: Response) => {
  const { keepText, problemText, tryText } = req.body ?? {};

  if (
    (keepText !== undefined && typeof keepText !== "string") ||
    (problemText !== undefined && typeof problemText !== "string") ||
    (tryText !== undefined && typeof tryText !== "string")
  ) {
    return res
      .status(400)
      .json({ error: "keepText, problemText, and tryText must be strings" });
  }

  try {
    const existing = db
      .prepare("SELECT id FROM retrospectives WHERE id = ?")
      .get(req.params.id);
    if (!existing)
      return res.status(404).json({ error: "Retrospective not found" });

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE retrospectives SET keepText = ?, problemText = ?, tryText = ?, updatedAt = ? WHERE id = ?`,
    ).run(keepText ?? "", problemText ?? "", tryText ?? "", now, req.params.id);

    res.json({ message: "Updated", updatedAt: now });
  } catch (err) {
    console.error("[Retrospectives] Failed to update retrospective:", err);
    res.status(500).json({ error: "Failed to update retrospective" });
  }
});

// Delete a retrospective
router.delete("/:id", (req: Request, res: Response) => {
  try {
    const result = db
      .prepare("DELETE FROM retrospectives WHERE id = ?")
      .run(req.params.id);
    if (result.changes === 0)
      return res.status(404).json({ error: "Retrospective not found" });
    res.json({ message: "Deleted" });
  } catch (err) {
    console.error("[Retrospectives] Failed to delete retrospective:", err);
    res.status(500).json({ error: "Failed to delete retrospective" });
  }
});

export default router;
