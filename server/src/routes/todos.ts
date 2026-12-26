import { Router, Request, Response } from "express";
import fs from "fs";
import path from "path";
import db from "../db/database";
import { v7 as uuidv7 } from "uuid";
import { startOfDay } from "date-fns";
import { format, formatInTimeZone } from "date-fns-tz";
import { requireAdmin } from "../middleware/auth";
import {
  getNextOccurrence,
  safeParseDate,
  type RecurringType,
  type RecurringEndOption,
} from "../utils/recurringDate";

const router = Router();
const UPLOAD_DIR =
  process.env.UPLOAD_DIR || path.resolve(__dirname, "../../data/uploads");
const DATE_STR_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const TIME_STR_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_VIRTUAL_ITERATIONS = 1000;
const MAX_TITLE_LENGTH = 500;
const MAX_DESCRIPTION_LENGTH = 10_000;

const VALID_PRIORITIES = new Set(["HIGH", "MEDIUM", "LOW"]);
const VALID_STATUSES = new Set(["TODO", "IN_PROGRESS", "DONE"]);
const VALID_RECURRING_TYPES = new Set<RecurringType>([
  "NONE",
  "DAILY",
  "WEEKLY",
  "MONTHLY",
  "YEARLY",
]);
const VALID_END_OPTIONS = new Set<RecurringEndOption>([
  "NONE",
  "DATE",
  "OCCURRENCES",
]);

interface TodoGroupJoinRow {
  id: string;
  groupId: string;
  dueDate: string;
  status: string;
  completedAt: string | null;
  title: string;
  description: string | null;
  isImportant: number;
  priority: string | null;
  recurringType: RecurringType;
  recurringWeeklyDays: string | null;
  recurringMonthlyDay: number | null;
  recurringMonthlyNthWeek: number | null;
  recurringMonthlyDayOfWeek: number | null;
  recurringYearlyMonth: number | null;
  recurringYearlyDay: number | null;
  notificationMinutesBefore: number | null;
  slackEnabled: number;
  slackNotificationTime: string | null;
  isPinned: number;
  isCopied: number;
  startDate: string | null;
  endOption: RecurringEndOption | null;
  endDate: string | null;
  endOccurrences: number | null;
  occurrenceCount: number | null;
}

interface AttachmentRow {
  id: string;
  groupId: string;
  originalName: string;
  filename: string;
  size: number;
  createdAt: string;
}

interface CopySourceRow {
  groupId: string;
  title: string;
  description: string | null;
  isImportant: number;
  priority: string | null;
  slackEnabled: number;
  slackNotificationTime: string | null;
  notificationMinutesBefore: number | null;
}

interface RecurringBodyInput {
  type?: RecurringType;
  weeklyDays?: number[] | null;
  monthlyDay?: number | null;
  monthlyNthWeek?: number | null;
  monthlyDayOfWeek?: number | null;
  yearlyMonth?: number | null;
  yearlyDay?: number | null;
  startDate?: string | null;
  endOption?: RecurringEndOption | null;
  endDate?: string | null;
  endOccurrences?: number | null;
}

interface TodoBodyInput {
  title?: unknown;
  description?: unknown;
  isImportant?: unknown;
  isPinned?: unknown;
  priority?: unknown;
  dueDate?: unknown;
  status?: unknown;
  completedAt?: unknown;
  recurring?: RecurringBodyInput | null;
  notification?: { minutesBefore?: unknown } | null;
  slackNotification?: { enabled?: unknown; time?: unknown } | null;
}

/** Validate YYYY-MM-DD format and verify it represents a real calendar date. */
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

/** Safely parse stored JSON weeklyDays without crashing GET/PUT on malformed rows. */
function parseWeeklyDays(raw: string | null): number[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      Array.isArray(parsed) &&
      parsed.every(
        (day) =>
          typeof day === "number" &&
          Number.isInteger(day) &&
          day >= 0 &&
          day <= 6,
      )
    ) {
      return parsed;
    }
  } catch {
    /* ignore malformed JSON */
  }
  return undefined;
}

/** Validate common todo fields shared by POST and PUT endpoints. */
function validateTodoFields(
  body: TodoBodyInput,
  mode: "create" | "update",
): string | null {
  if (mode === "create") {
    if (typeof body.title !== "string" || !body.title.trim()) {
      return "Title is required";
    }
    if (!isValidDateStr(body.dueDate)) {
      return "Valid dueDate (YYYY-MM-DD) is required";
    }
  } else {
    if (body.title !== undefined) {
      if (typeof body.title !== "string" || !body.title.trim()) {
        return "Title must be a non-empty string";
      }
    }
    if (body.dueDate !== undefined && !isValidDateStr(body.dueDate)) {
      return "dueDate must be a valid YYYY-MM-DD date";
    }
  }

  if (
    typeof body.title === "string" &&
    body.title.trim().length > MAX_TITLE_LENGTH
  ) {
    return `Title must not exceed ${MAX_TITLE_LENGTH} characters`;
  }
  if (body.description !== undefined && body.description !== null) {
    if (typeof body.description !== "string") {
      return "Description must be a string";
    }
    if (body.description.length > MAX_DESCRIPTION_LENGTH) {
      return `Description must not exceed ${MAX_DESCRIPTION_LENGTH} characters`;
    }
  }
  if (
    body.priority !== undefined &&
    body.priority !== null &&
    (typeof body.priority !== "string" || !VALID_PRIORITIES.has(body.priority))
  ) {
    return "Invalid priority value";
  }
  if (
    body.status !== undefined &&
    body.status !== null &&
    (typeof body.status !== "string" || !VALID_STATUSES.has(body.status))
  ) {
    return "Invalid status value";
  }
  if (
    body.slackNotification?.time !== undefined &&
    body.slackNotification?.time !== null &&
    body.slackNotification?.time !== "" &&
    (typeof body.slackNotification.time !== "string" ||
      !TIME_STR_REGEX.test(body.slackNotification.time))
  ) {
    return "slackNotification.time must be in HH:mm format";
  }
  if (body.recurring) {
    if (
      body.recurring.type !== undefined &&
      !VALID_RECURRING_TYPES.has(body.recurring.type)
    ) {
      return "Invalid recurring type";
    }
    if (
      body.recurring.endOption !== undefined &&
      body.recurring.endOption !== null &&
      !VALID_END_OPTIONS.has(body.recurring.endOption)
    ) {
      return "Invalid recurring endOption";
    }
    if (
      body.recurring.endDate !== undefined &&
      body.recurring.endDate !== null &&
      body.recurring.endDate !== "" &&
      !isValidDateStr(body.recurring.endDate)
    ) {
      return "recurring.endDate must be a valid YYYY-MM-DD date";
    }
  }
  return null;
}

// Require admin authentication on all todo routes
router.use(requireAdmin);

// Get all (batched attachment lookup eliminates per-row correlated subquery)
router.get("/", (_req: Request, res: Response) => {
  const sql = `
    SELECT
      t.id, t.groupId, t.dueDate, t.status, t.completedAt,
      g.title, g.description, g.isImportant, g.priority,
      g.recurringType, g.recurringWeeklyDays, g.recurringMonthlyDay,
      g.recurringMonthlyNthWeek, g.recurringMonthlyDayOfWeek,
      g.recurringYearlyMonth, g.recurringYearlyDay, g.notificationMinutesBefore,
      g.slackEnabled, g.slackNotificationTime, g.isPinned, g.isCopied,
      g.startDate, g.endOption, g.endDate, g.endOccurrences, g.occurrenceCount
    FROM todos t
    JOIN todo_groups g ON t.groupId = g.id
  `;

  try {
    const rows = db.prepare(sql).all() as TodoGroupJoinRow[];
    const attachmentRows = db
      .prepare(
        `SELECT id, groupId, originalName, filename, size, createdAt
         FROM todo_attachments
         ORDER BY createdAt ASC`,
      )
      .all() as AttachmentRow[];

    const attachmentsByGroup = new Map<string, AttachmentRow[]>();
    for (const att of attachmentRows) {
      const list = attachmentsByGroup.get(att.groupId);
      if (list) {
        list.push(att);
      } else {
        attachmentsByGroup.set(att.groupId, [att]);
      }
    }

    const formatted = rows.map((r) => ({
      id: r.id,
      groupId: r.groupId,
      title: r.title,
      description: r.description,
      isImportant: Boolean(r.isImportant),
      priority: r.priority || (r.isImportant ? "HIGH" : "MEDIUM"),
      dueDate: r.dueDate,
      status: r.status,
      recurring: {
        type: r.recurringType,
        weeklyDays: parseWeeklyDays(r.recurringWeeklyDays),
        monthlyDay: r.recurringMonthlyDay,
        monthlyNthWeek: r.recurringMonthlyNthWeek,
        monthlyDayOfWeek: r.recurringMonthlyDayOfWeek,
        yearlyMonth: r.recurringYearlyMonth,
        yearlyDay: r.recurringYearlyDay,
        startDate: r.startDate,
        endOption: r.endOption,
        endDate: r.endDate,
        endOccurrences: r.endOccurrences,
        occurrenceCount: r.occurrenceCount,
      },
      notification:
        r.notificationMinutesBefore != null
          ? { minutesBefore: r.notificationMinutesBefore }
          : undefined,
      slackNotification: {
        enabled: Boolean(r.slackEnabled),
        time: r.slackNotificationTime || "09:00",
      },
      isPinned: Boolean(r.isPinned),
      isCopied: Boolean(r.isCopied),
      completedAt: r.completedAt,
      attachments: attachmentsByGroup.get(r.groupId) ?? [],
    }));

    res.json(formatted);
  } catch (err) {
    console.error("[Todos] Failed to fetch todos:", err);
    res.status(500).json({ error: "Failed to fetch todos" });
  }
});

// Create
router.post("/", (req: Request, res: Response) => {
  const body = (req.body ?? {}) as TodoBodyInput;
  const validationError = validateTodoFields(body, "create");
  if (validationError) {
    return res.status(400).json({ error: validationError });
  }

  const trimmedTitle = (body.title as string).trim();
  const description =
    typeof body.description === "string" && body.description.length > 0
      ? body.description
      : null;
  const isImportant = Boolean(body.isImportant);
  const isPinned = Boolean(body.isPinned);
  const dueDate = body.dueDate as string;
  const effectivePriority =
    (body.priority as string | undefined) || (isImportant ? "HIGH" : "MEDIUM");
  const effectiveStatus = (body.status as string | undefined) || "TODO";
  const recurring = body.recurring ?? undefined;
  const effectiveRecurringType: RecurringType = isPinned
    ? "NONE"
    : recurring?.type || "NONE";

  const notificationMinutes =
    typeof body.notification?.minutesBefore === "number" &&
    Number.isFinite(body.notification.minutesBefore)
      ? body.notification.minutesBefore
      : null;
  const slackEnabled = Boolean(body.slackNotification?.enabled);
  const slackTime =
    typeof body.slackNotification?.time === "string" &&
    body.slackNotification.time
      ? body.slackNotification.time
      : null;

  const weeklyDays =
    effectiveRecurringType === "WEEKLY" && Array.isArray(recurring?.weeklyDays)
      ? recurring.weeklyDays
      : null;
  const monthlyDay =
    effectiveRecurringType === "MONTHLY" && recurring?.monthlyDay != null
      ? recurring.monthlyDay
      : null;
  const monthlyNthWeek =
    effectiveRecurringType === "MONTHLY" && recurring?.monthlyNthWeek != null
      ? recurring.monthlyNthWeek
      : null;
  const monthlyDayOfWeek =
    effectiveRecurringType === "MONTHLY" && recurring?.monthlyDayOfWeek != null
      ? recurring.monthlyDayOfWeek
      : null;
  const yearlyMonth =
    effectiveRecurringType === "YEARLY" && recurring?.yearlyMonth != null
      ? recurring.yearlyMonth
      : null;
  const yearlyDay =
    effectiveRecurringType === "YEARLY" && recurring?.yearlyDay != null
      ? recurring.yearlyDay
      : null;
  const startDate = recurring?.startDate || dueDate;
  const endOption: RecurringEndOption = recurring?.endOption || "NONE";
  const endDate = recurring?.endDate || null;
  const endOccurrences = recurring?.endOccurrences ?? null;

  const groupId = uuidv7();
  const todoId = uuidv7();

  const groupSql = `
    INSERT INTO todo_groups (
      id, title, description, isImportant, priority, isPinned,
      recurringType, recurringWeeklyDays, recurringMonthlyDay, recurringMonthlyNthWeek, recurringMonthlyDayOfWeek, recurringYearlyMonth, recurringYearlyDay,
      notificationMinutesBefore, slackEnabled, slackNotificationTime, startDate, endOption, endDate, endOccurrences, occurrenceCount
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `;

  const groupParams = [
    groupId,
    trimmedTitle,
    description,
    isImportant ? 1 : 0,
    effectivePriority,
    isPinned ? 1 : 0,
    effectiveRecurringType,
    weeklyDays ? JSON.stringify(weeklyDays) : null,
    monthlyDay,
    monthlyNthWeek,
    monthlyDayOfWeek,
    yearlyMonth,
    yearlyDay,
    notificationMinutes,
    slackEnabled ? 1 : 0,
    slackTime,
    startDate,
    endOption,
    endDate,
    endOccurrences,
  ];

  try {
    // Wrap multi-table insert in a transaction to avoid orphaned todo_groups rows
    const createTx = db.transaction(() => {
      db.prepare(groupSql).run(...groupParams);
      db.prepare(
        `INSERT INTO todos (id, groupId, dueDate, status, completedAt)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(todoId, groupId, dueDate, effectiveStatus, null);
    });
    createTx();

    // Return clean persisted representation without echoing untrusted req.body properties
    res.json({
      id: todoId,
      groupId,
      title: trimmedTitle,
      description,
      isImportant,
      isPinned,
      priority: effectivePriority,
      dueDate,
      status: effectiveStatus,
      completedAt: null,
      recurring: {
        type: effectiveRecurringType,
        weeklyDays: weeklyDays ?? undefined,
        monthlyDay,
        monthlyNthWeek,
        monthlyDayOfWeek,
        yearlyMonth,
        yearlyDay,
        startDate,
        endOption,
        endDate,
        endOccurrences,
        occurrenceCount: 1,
      },
      notification:
        notificationMinutes != null
          ? { minutesBefore: notificationMinutes }
          : undefined,
      slackNotification: {
        enabled: slackEnabled,
        time: slackTime || "09:00",
      },
      attachments: [],
    });
  } catch (err) {
    console.error("[Todos] Failed to create todo:", err);
    res.status(500).json({ error: "Failed to create todo" });
  }
});

// Update
router.put("/:id", (req: Request, res: Response) => {
  const { id } = req.params;
  const updates = (req.body ?? {}) as TodoBodyInput;
  const validationError = validateTodoFields(updates, "update");
  if (validationError) {
    return res.status(400).json({ error: validationError });
  }

  const fetchSql = `
    SELECT
      t.id, t.groupId, t.dueDate, t.status, t.completedAt,
      g.title, g.description, g.isImportant, g.priority,
      g.recurringType, g.recurringWeeklyDays, g.recurringMonthlyDay,
      g.recurringMonthlyNthWeek, g.recurringMonthlyDayOfWeek,
      g.recurringYearlyMonth, g.recurringYearlyDay, g.notificationMinutesBefore,
      g.slackEnabled, g.slackNotificationTime, g.isPinned, g.isCopied,
      g.startDate, g.endOption, g.endDate, g.endOccurrences, g.occurrenceCount
    FROM todos t
    JOIN todo_groups g ON t.groupId = g.id
    WHERE t.id = ?
  `;

  try {
    // Execute read, update, and recurring spawn/rollback atomically inside one transaction
    const updateTx = db.transaction(
      (): { status: number; body: Record<string, unknown> } => {
        const row = db.prepare(fetchSql).get(id) as
          TodoGroupJoinRow | undefined;
        if (!row) return { status: 404, body: { error: "Todo not found" } };

        const effectiveIsPinned =
          updates.isPinned !== undefined
            ? updates.isPinned
              ? 1
              : 0
            : row.isPinned;

        const effectiveSlackEnabled =
          updates.slackNotification?.enabled !== undefined
            ? updates.slackNotification.enabled
              ? 1
              : 0
            : row.slackEnabled;
        const effectiveSlackTime =
          updates.slackNotification?.time !== undefined
            ? (updates.slackNotification.time as string) || null
            : row.slackNotificationTime;
        const effectiveNotificationMinutes =
          updates.notification !== undefined
            ? typeof updates.notification?.minutesBefore === "number" &&
              Number.isFinite(updates.notification.minutesBefore)
              ? updates.notification.minutesBefore
              : null
            : row.notificationMinutesBefore;

        const effectiveTitle =
          typeof updates.title === "string" ? updates.title.trim() : row.title;
        const effectiveDesc =
          updates.description !== undefined
            ? (updates.description as string | null)
            : row.description;
        const effectiveImportant =
          updates.isImportant !== undefined
            ? updates.isImportant
              ? 1
              : 0
            : row.isImportant;
        const effectivePriority =
          updates.priority !== undefined
            ? (updates.priority as string)
            : row.priority || (effectiveImportant ? "HIGH" : "MEDIUM");

        let effRecType: RecurringType = row.recurringType;
        let effRecWeekly: number[] | null =
          parseWeeklyDays(row.recurringWeeklyDays) ?? null;
        let effRecMonthDay = row.recurringMonthlyDay;
        let effRecMonthNth = row.recurringMonthlyNthWeek;
        let effRecMonthDOW = row.recurringMonthlyDayOfWeek;
        let effRecYearMonth = row.recurringYearlyMonth;
        let effRecYearDay = row.recurringYearlyDay;

        let effStartDate = row.startDate;
        let effEndOption = row.endOption;
        let effEndDate = row.endDate;
        let effEndOccurrences = row.endOccurrences;

        if (updates.recurring) {
          effRecType = updates.recurring.type ?? row.recurringType;
          effRecWeekly = updates.recurring.weeklyDays ?? null;
          effRecMonthDay = updates.recurring.monthlyDay ?? null;
          effRecMonthNth = updates.recurring.monthlyNthWeek ?? null;
          effRecMonthDOW =
            updates.recurring.monthlyDayOfWeek !== undefined
              ? updates.recurring.monthlyDayOfWeek
              : null;
          effRecYearMonth = updates.recurring.yearlyMonth ?? null;
          effRecYearDay = updates.recurring.yearlyDay ?? null;
          effStartDate =
            updates.recurring.startDate !== undefined
              ? updates.recurring.startDate
              : row.startDate;
          effEndOption =
            updates.recurring.endOption !== undefined
              ? updates.recurring.endOption
              : row.endOption;
          effEndDate =
            updates.recurring.endDate !== undefined
              ? updates.recurring.endDate
              : row.endDate;
          effEndOccurrences =
            updates.recurring.endOccurrences !== undefined
              ? updates.recurring.endOccurrences
              : row.endOccurrences;
        }

        const effectiveDueDate =
          updates.dueDate !== undefined
            ? (updates.dueDate as string)
            : row.dueDate;
        const effectiveStatus =
          updates.status !== undefined
            ? (updates.status as string)
            : row.status;
        const effectiveCompletedAt =
          updates.completedAt !== undefined
            ? (updates.completedAt as string | null)
            : row.completedAt;

        const groupId = row.groupId;

        if (effectiveIsPinned) {
          effRecType = "NONE";
        }

        // Persist notificationMinutesBefore alongside all other todo_groups fields
        db.prepare(
          `
        UPDATE todo_groups SET
          title = ?, description = ?, isImportant = ?, priority = ?, isPinned = ?,
          recurringType = ?, recurringWeeklyDays = ?, recurringMonthlyDay = ?,
          recurringMonthlyNthWeek = ?, recurringMonthlyDayOfWeek = ?,
          recurringYearlyMonth = ?, recurringYearlyDay = ?,
          notificationMinutesBefore = ?,
          slackEnabled = ?, slackNotificationTime = ?,
          startDate = ?, endOption = ?, endDate = ?, endOccurrences = ?
        WHERE id = ?
      `,
        ).run(
          effectiveTitle,
          effectiveDesc,
          effectiveImportant,
          effectivePriority,
          effectiveIsPinned,
          effRecType,
          effRecWeekly ? JSON.stringify(effRecWeekly) : null,
          effRecMonthDay,
          effRecMonthNth,
          effRecMonthDOW,
          effRecYearMonth,
          effRecYearDay,
          effectiveNotificationMinutes,
          effectiveSlackEnabled,
          effectiveSlackTime,
          effStartDate,
          effEndOption,
          effEndDate,
          effEndOccurrences,
          groupId,
        );

        const todoResult = db
          .prepare(
            `UPDATE todos SET dueDate = ?, status = ?, completedAt = ? WHERE id = ?`,
          )
          .run(effectiveDueDate, effectiveStatus, effectiveCompletedAt, id);

        // When pinning a previously recurring task, clean up future spawned TODO instances
        if (effectiveIsPinned && !row.isPinned) {
          const pinCleanup = db
            .prepare(
              "DELETE FROM todos WHERE groupId = ? AND id != ? AND status = 'TODO' AND dueDate > ?",
            )
            .run(groupId, id, effectiveDueDate);
          if (pinCleanup.changes > 0) {
            db.prepare(
              "UPDATE todo_groups SET occurrenceCount = MAX(0, occurrenceCount - ?) WHERE id = ?",
            ).run(pinCleanup.changes, groupId);
          }
        }

        const isTransitionToDone =
          effectiveStatus === "DONE" && row.status !== "DONE";
        const isRecurrenceChangeWhileDone =
          effectiveStatus === "DONE" &&
          row.status === "DONE" &&
          updates.recurring != null;

        if (
          (isTransitionToDone || isRecurrenceChangeWhileDone) &&
          effRecType !== "NONE"
        ) {
          let adjustedOccurrenceCount = Number(row.occurrenceCount) || 0;
          let spawnBaseDate = effectiveDueDate;

          if (isRecurrenceChangeWhileDone) {
            // Spawn from the latest DONE occurrence in this group to preserve newer completed instances
            const latestDoneRow = db
              .prepare(
                "SELECT MAX(dueDate) as latestDoneDate FROM todos WHERE groupId = ? AND status = 'DONE'",
              )
              .get(groupId) as { latestDoneDate: string | null } | undefined;
            if (latestDoneRow?.latestDoneDate) {
              spawnBaseDate = latestDoneRow.latestDoneDate;
            }

            const cleanupResult = db
              .prepare(
                "DELETE FROM todos WHERE groupId = ? AND status = 'TODO' AND dueDate > ?",
              )
              .run(groupId, spawnBaseDate);
            if (cleanupResult.changes > 0) {
              adjustedOccurrenceCount = Math.max(
                0,
                adjustedOccurrenceCount - cleanupResult.changes,
              );
              db.prepare(
                "UPDATE todo_groups SET occurrenceCount = MAX(0, occurrenceCount - ?) WHERE id = ?",
              ).run(cleanupResult.changes, groupId);
            }
          }

          if (
            effEndOption === "OCCURRENCES" &&
            effEndOccurrences &&
            adjustedOccurrenceCount >= effEndOccurrences
          ) {
            return {
              status: 200,
              body: { message: "Updated", changes: todoResult.changes },
            };
          }

          const nextDate = getNextOccurrence(
            spawnBaseDate,
            {
              type: effRecType,
              weeklyDays: effRecWeekly ?? undefined,
              monthlyDay: effRecMonthDay ?? undefined,
              monthlyNthWeek: effRecMonthNth ?? undefined,
              monthlyDayOfWeek: effRecMonthDOW ?? undefined,
              yearlyMonth: effRecYearMonth ?? undefined,
              yearlyDay: effRecYearDay ?? undefined,
            },
            true,
          );

          if (nextDate) {
            if (effEndOption === "DATE" && effEndDate) {
              if (
                nextDate.getTime() >
                startOfDay(safeParseDate(effEndDate)).getTime()
              ) {
                return {
                  status: 200,
                  body: { message: "Updated", changes: todoResult.changes },
                };
              }
            }

            const nextDateStr = format(nextDate, "yyyy-MM-dd");

            const existing = db
              .prepare("SELECT id FROM todos WHERE groupId = ? AND dueDate = ?")
              .get(groupId, nextDateStr);
            if (existing) {
              return {
                status: 200,
                body: { message: "Updated", changes: todoResult.changes },
              };
            }

            db.prepare(
              `INSERT INTO todos (id, groupId, dueDate, status, completedAt)
             VALUES (?, ?, ?, 'TODO', NULL)`,
            ).run(uuidv7(), groupId, nextDateStr);

            db.prepare(
              "UPDATE todo_groups SET occurrenceCount = occurrenceCount + 1 WHERE id = ?",
            ).run(groupId);
          }

          return {
            status: 200,
            body: { message: "Updated", changes: todoResult.changes },
          };
        } else if (
          effectiveStatus !== "DONE" &&
          row.status === "DONE" &&
          effRecType !== "NONE"
        ) {
          // Restrict rollback deletion strictly before any subsequent DONE instance so newer history stays intact
          const nextDoneRow = db
            .prepare(
              "SELECT MIN(dueDate) as nextDoneDate FROM todos WHERE groupId = ? AND status = 'DONE' AND dueDate > ?",
            )
            .get(groupId, row.dueDate) as
            { nextDoneDate: string | null } | undefined;

          const rollbackResult = nextDoneRow?.nextDoneDate
            ? db
                .prepare(
                  `DELETE FROM todos
                   WHERE groupId = ? AND status = 'TODO' AND dueDate > ? AND dueDate < ?`,
                )
                .run(groupId, row.dueDate, nextDoneRow.nextDoneDate)
            : db
                .prepare(
                  `DELETE FROM todos
                   WHERE groupId = ? AND status = 'TODO' AND dueDate > ?`,
                )
                .run(groupId, row.dueDate);

          if (rollbackResult.changes > 0) {
            db.prepare(
              "UPDATE todo_groups SET occurrenceCount = MAX(0, occurrenceCount - ?) WHERE id = ?",
            ).run(rollbackResult.changes, groupId);
            return {
              status: 200,
              body: {
                message: "Updated and rolled back",
                changes: rollbackResult.changes,
              },
            };
          }
        }

        return {
          status: 200,
          body: { message: "Updated", changes: todoResult.changes },
        };
      },
    );

    const outcome = updateTx();
    res.status(outcome.status).json(outcome.body);
  } catch (err) {
    console.error("[Todos] Failed to update todo:", err);
    res.status(500).json({ error: "Failed to update todo" });
  }
});

// Complete Virtual Task (Skip intermediate)
router.post("/:id/complete-virtual", (req: Request, res: Response) => {
  const { id } = req.params;
  const { targetDate } = req.body ?? {};

  if (!isValidDateStr(targetDate)) {
    return res
      .status(400)
      .json({ error: "Valid targetDate (YYYY-MM-DD) is required." });
  }

  const fetchSql = `
    SELECT
      t.id, t.groupId, t.dueDate, t.status, t.completedAt,
      g.title, g.description, g.isImportant, g.priority,
      g.recurringType, g.recurringWeeklyDays, g.recurringMonthlyDay,
      g.recurringMonthlyNthWeek, g.recurringMonthlyDayOfWeek,
      g.recurringYearlyMonth, g.recurringYearlyDay, g.notificationMinutesBefore,
      g.slackEnabled, g.slackNotificationTime, g.isPinned, g.isCopied,
      g.startDate, g.endOption, g.endDate, g.endOccurrences, g.occurrenceCount
    FROM todos t
    JOIN todo_groups g ON t.groupId = g.id
    WHERE t.id = ?
  `;

  try {
    const completeTx = db.transaction(
      (): { status: number; body: Record<string, unknown> } => {
        const row = db.prepare(fetchSql).get(id) as
          TodoGroupJoinRow | undefined;
        if (!row)
          return { status: 404, body: { error: "Base task not found" } };

        if (row.recurringType === "NONE") {
          return {
            status: 400,
            body: { error: "Task is not a recurring series." },
          };
        }

        const recConfig = {
          type: row.recurringType,
          weeklyDays: parseWeeklyDays(row.recurringWeeklyDays),
          monthlyDay: row.recurringMonthlyDay ?? undefined,
          monthlyNthWeek: row.recurringMonthlyNthWeek ?? undefined,
          monthlyDayOfWeek: row.recurringMonthlyDayOfWeek ?? undefined,
          yearlyMonth: row.recurringYearlyMonth ?? undefined,
          yearlyDay: row.recurringYearlyDay ?? undefined,
        };

        // Load existing dates upfront so endOccurrences checks never double-count existing rows
        const existingRows = db
          .prepare("SELECT dueDate FROM todos WHERE groupId = ?")
          .all(row.groupId) as { dueDate: string }[];
        const existingDates = new Set(existingRows.map((r) => r.dueDate));
        let projectedTotalCount = Math.max(
          Number(row.occurrenceCount) || 0,
          existingDates.size,
        );

        const endDateMs =
          row.endOption === "DATE" && row.endDate
            ? startOfDay(safeParseDate(row.endDate)).getTime()
            : null;

        // Use safeParseDate for both base and target to avoid UTC vs local midnight mismatch
        let currentDate = safeParseDate(row.dueDate);
        const targetDateObj = safeParseDate(targetDate);
        const targetDateMs = startOfDay(targetDateObj).getTime();
        const datesToInsert: Date[] = [];
        let iterations = 0;

        // Cap loop iterations and enforce endDate/endOccurrences inside the loop
        while (iterations < MAX_VIRTUAL_ITERATIONS) {
          const nextDate = getNextOccurrence(currentDate, recConfig, true);
          if (!nextDate) break;

          const nextDateMs = startOfDay(nextDate).getTime();
          if (nextDateMs > targetDateMs) {
            break;
          }
          if (endDateMs !== null && nextDateMs > endDateMs) {
            break;
          }

          const nextDateStr = format(nextDate, "yyyy-MM-dd");
          const alreadyExists = existingDates.has(nextDateStr);

          if (
            !alreadyExists &&
            row.endOption === "OCCURRENCES" &&
            row.endOccurrences &&
            projectedTotalCount >= row.endOccurrences
          ) {
            break;
          }

          datesToInsert.push(nextDate);
          if (!alreadyExists) {
            projectedTotalCount++;
          }
          currentDate = nextDate;
          iterations++;

          if (nextDateMs === targetDateMs) {
            break;
          }
        }

        if (
          iterations >= MAX_VIRTUAL_ITERATIONS &&
          startOfDay(currentDate).getTime() < targetDateMs
        ) {
          return {
            status: 400,
            body: { error: "Target date is too far in the future." },
          };
        }

        // Verify the final generated occurrence aligns exactly with targetDateMs
        const lastGeneratedDate = datesToInsert[datesToInsert.length - 1];
        if (
          !lastGeneratedDate ||
          startOfDay(lastGeneratedDate).getTime() !== targetDateMs
        ) {
          return {
            status: 400,
            body: { error: "Target date is not a valid future occurrence." },
          };
        }

        const allInserts = datesToInsert.map((d) => ({
          date: d,
          status: startOfDay(d).getTime() === targetDateMs ? "DONE" : "TODO",
        }));

        const nextAfterTarget = getNextOccurrence(currentDate, recConfig, true);
        if (nextAfterTarget) {
          const nextMs = startOfDay(nextAfterTarget).getTime();
          const nextAfterStr = format(nextAfterTarget, "yyyy-MM-dd");
          let canSpawn = !existingDates.has(nextAfterStr);
          if (canSpawn && endDateMs !== null && nextMs > endDateMs) {
            canSpawn = false;
          }
          if (
            canSpawn &&
            row.endOption === "OCCURRENCES" &&
            row.endOccurrences &&
            projectedTotalCount >= row.endOccurrences
          ) {
            canSpawn = false;
          }

          if (canSpawn) {
            allInserts.push({ date: nextAfterTarget, status: "TODO" });
          }
        }

        const insertStmt = db.prepare(
          `INSERT INTO todos (id, groupId, dueDate, status, completedAt) VALUES (?, ?, ?, ?, ?)`,
        );
        let insertedCount = 0;
        for (const item of allInserts) {
          const dateStr = format(item.date, "yyyy-MM-dd");
          if (existingDates.has(dateStr)) continue;
          existingDates.add(dateStr);

          const isDone = item.status === "DONE";
          const completedStr = isDone ? new Date().toISOString() : null;
          insertStmt.run(
            uuidv7(),
            row.groupId,
            dateStr,
            item.status,
            completedStr,
          );
          insertedCount++;
        }

        if (insertedCount > 0) {
          db.prepare(
            "UPDATE todo_groups SET occurrenceCount = occurrenceCount + ? WHERE id = ?",
          ).run(insertedCount, row.groupId);
        }

        return {
          status: 200,
          body: { message: "Successfully skipped and completed virtual task." },
        };
      },
    );

    const outcome = completeTx();
    res.status(outcome.status).json(outcome.body);
  } catch (err) {
    console.error("[Todos] Failed to complete virtual task:", err);
    res.status(500).json({ error: "Failed to complete virtual task" });
  }
});

// Copy to Today (create a one-time copy of a task for today)
router.post("/:id/copy-to-today", (req: Request, res: Response) => {
  const { id } = req.params;

  const fetchSql = `
    SELECT t.groupId, g.title, g.description, g.isImportant, g.priority,
           g.slackEnabled, g.slackNotificationTime, g.notificationMinutesBefore
    FROM todos t
    JOIN todo_groups g ON t.groupId = g.id
    WHERE t.id = ?
  `;

  try {
    const copyTx = db.transaction(
      (): { status: number; body: Record<string, unknown> } => {
        const row = db.prepare(fetchSql).get(id) as CopySourceRow | undefined;
        if (!row) return { status: 404, body: { error: "Todo not found" } };

        const tzRow = db
          .prepare("SELECT value FROM system_settings WHERE key = 'timezone'")
          .get() as { value: string } | undefined;
        const timezone = tzRow?.value || "Asia/Seoul";
        let today: string;
        try {
          today = formatInTimeZone(new Date(), timezone, "yyyy-MM-dd");
        } catch {
          // Fallback safely if stored timezone value is invalid
          today = formatInTimeZone(new Date(), "Asia/Seoul", "yyyy-MM-dd");
        }
        const newGroupId = uuidv7();
        const newTodoId = uuidv7();

        db.prepare(
          `
        INSERT INTO todo_groups (
          id, title, description, isImportant, priority, isCopied,
          recurringType, slackEnabled, slackNotificationTime,
          notificationMinutesBefore, startDate, endOption, occurrenceCount
        ) VALUES (?, ?, ?, ?, ?, 1, 'NONE', ?, ?, ?, ?, 'NONE', 1)
      `,
        ).run(
          newGroupId,
          row.title,
          row.description,
          row.isImportant,
          row.priority,
          row.slackEnabled,
          row.slackNotificationTime,
          row.notificationMinutesBefore,
          today,
        );

        db.prepare(
          `INSERT INTO todos (id, groupId, dueDate, status, completedAt)
         VALUES (?, ?, ?, 'TODO', NULL)`,
        ).run(newTodoId, newGroupId, today);

        return { status: 200, body: { id: newTodoId, groupId: newGroupId } };
      },
    );

    const outcome = copyTx();
    res.status(outcome.status).json(outcome.body);
  } catch (err) {
    console.error("[Todos] Failed to copy task to today:", err);
    res.status(500).json({ error: "Failed to copy task to today" });
  }
});

// Delete
router.delete("/:id", (req: Request, res: Response) => {
  try {
    const row = db
      .prepare("SELECT groupId FROM todos WHERE id = ?")
      .get(req.params.id) as { groupId: string } | undefined;
    if (!row) return res.status(404).json({ error: "Todo not found" });

    // Query attachment filenames before cascading delete so physical files are not orphaned on disk
    const attachments = db
      .prepare("SELECT filename FROM todo_attachments WHERE groupId = ?")
      .all(row.groupId) as { filename: string }[];

    const result = db
      .prepare("DELETE FROM todo_groups WHERE id = ?")
      .run(row.groupId);

    for (const att of attachments) {
      const safeName = path.basename(att.filename);
      const resolved = path.resolve(UPLOAD_DIR, safeName);
      if (resolved.startsWith(UPLOAD_DIR + path.sep)) {
        try {
          if (fs.existsSync(resolved)) fs.unlinkSync(resolved);
        } catch {
          /* ignore cleanup errors */
        }
      }
    }

    res.json({
      message: "Deleted group and instance(s)",
      changes: result.changes,
    });
  } catch (err) {
    console.error("[Todos] Failed to delete todo:", err);
    res.status(500).json({ error: "Failed to delete todo" });
  }
});

export default router;
