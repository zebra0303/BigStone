import cron, { ScheduledTask } from "node-cron";
import db from "../db/database";
import { formatInTimeZone } from "date-fns-tz";
import { sendSlackNotification } from "../utils/slack";

interface NotificationTaskRow {
  groupId: string;
  title: string;
  description: string | null;
  priority: string | null;
  dueDate: string;
  todoId: string;
}

const SLACK_CONCURRENCY = 5;

function getSystemSetting(key: string, fallback: string): string {
  try {
    const row = db
      .prepare("SELECT value FROM system_settings WHERE key = ?")
      .get(key) as { value: string } | undefined;
    return row?.value || fallback;
  } catch {
    return fallback;
  }
}

/** Escape Slack mrkdwn control characters in user-provided text. */
function escapeSlackText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Format localized Slack notification payload according to system language setting. */
function formatNotificationPayload(
  item: NotificationTaskRow,
  language: string,
): { message: string; blocks: unknown[] } {
  const isEnglish = language.startsWith("en");
  const priorityEmoji =
    item.priority === "HIGH" ? "🔴" : item.priority === "MEDIUM" ? "🟡" : "🟢";
  const priorityText = isEnglish
    ? item.priority === "HIGH"
      ? "High"
      : item.priority === "MEDIUM"
        ? "Medium"
        : "Low"
    : item.priority === "HIGH"
      ? "높음"
      : item.priority === "MEDIUM"
        ? "보통"
        : "낮음";

  const message = isEnglish
    ? "[BigStone Reminder] You have a task due today!"
    : "[BigStone 알림] 오늘 할 일이 있습니다!";
  const titleLabel = isEnglish ? "Title" : "제목";
  const priorityLabel = isEnglish ? "Priority" : "우선순위";
  const descLabel = isEnglish ? "Description" : "설명";

  const safeTitle = escapeSlackText(String(item.title ?? ""));
  const safeDesc = item.description
    ? `\n*${descLabel}:* ${escapeSlackText(String(item.description))}`
    : "";

  const blocks = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*${message}*\n*${titleLabel}:* ${safeTitle}\n*${priorityLabel}:* ${priorityEmoji} ${priorityText}${safeDesc}`,
      },
    },
  ];

  return { message, blocks };
}

/**
 * Starts the notification scheduler and returns its handle for graceful shutdown.
 */
export function startNotificationService(): ScheduledTask {
  // Track notifications sent per day to avoid duplicate bursts within the same minute
  const sentToday = new Set<string>();
  let lastCheckedDay = "";
  // Overlap guard prevents concurrent cron ticks when Slack webhook calls are slow
  let isRunning = false;

  const task = cron.schedule("* * * * *", async () => {
    if (isRunning) return;
    isRunning = true;

    try {
      const timezone = getSystemSetting("timezone", "Asia/Seoul");
      const language = getSystemSetting("language", "ko");
      const now = new Date();
      let currentTime: string;
      let todayStr: string;
      try {
        currentTime = formatInTimeZone(now, timezone, "HH:mm");
        todayStr = formatInTimeZone(now, timezone, "yyyy-MM-dd");
      } catch {
        // Fallback to Asia/Seoul if DB contains an invalid IANA timezone string
        currentTime = formatInTimeZone(now, "Asia/Seoul", "HH:mm");
        todayStr = formatInTimeZone(now, "Asia/Seoul", "yyyy-MM-dd");
      }

      if (todayStr !== lastCheckedDay) {
        sentToday.clear();
        lastCheckedDay = todayStr;
      }

      const query = `
        SELECT
          tg.id as groupId,
          tg.title,
          tg.description,
          tg.priority,
          t.dueDate,
          t.id as todoId
        FROM todo_groups tg
        JOIN todos t ON tg.id = t.groupId
        WHERE tg.slackEnabled = 1
          AND tg.slackNotificationTime = ?
          AND t.dueDate = ?
          AND t.status != 'DONE'
      `;

      const tasksToNotify = db
        .prepare(query)
        .all(currentTime, todayStr) as NotificationTaskRow[];

      const pendingItems = tasksToNotify.filter(
        (item) => !sentToday.has(`${item.todoId}:${todayStr}:${currentTime}`),
      );

      let sentCount = 0;
      // Send in bounded concurrent batches using Promise.allSettled so one slow webhook never blocks the rest
      for (let i = 0; i < pendingItems.length; i += SLACK_CONCURRENCY) {
        const batch = pendingItems.slice(i, i + SLACK_CONCURRENCY);
        const results = await Promise.allSettled(
          batch.map(async (item) => {
            const dedupKey = `${item.todoId}:${todayStr}:${currentTime}`;
            const { message, blocks } = formatNotificationPayload(
              item,
              language,
            );
            const ok = await sendSlackNotification(message, blocks);
            if (ok) {
              sentToday.add(dedupKey);
              return true;
            }
            return false;
          }),
        );
        for (const result of results) {
          if (result.status === "fulfilled" && result.value) {
            sentCount++;
          }
        }
      }

      if (sentCount > 0) {
        console.log(
          `[Notification] Sent ${sentCount} Slack notification(s) at ${currentTime}`,
        );
      }
    } catch (error) {
      console.error("[Notification Error]", error);
    } finally {
      isRunning = false;
    }
  });

  console.log("Notification service started (checking every minute).");
  return task;
}
