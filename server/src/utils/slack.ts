import { isValidSlackWebhookUrl, sendSlackWebhook } from "@zebra/core/server";
import db from "../db/database";

function getSlackWebhookUrl(): string | null {
  try {
    const row = db
      .prepare(
        "SELECT value FROM system_settings WHERE key = 'slack_webhook_url'",
      )
      .get() as { value: string } | undefined;
    return row?.value || null;
  } catch (error) {
    console.error("Error fetching Slack Webhook URL from DB:", error);
    return null;
  }
}

/**
 * Sends a message to Slack via @zebra/core/server SSRF-hardened sendSlackWebhook.
 */
export async function sendSlackNotification(
  text: string,
  blocks?: unknown[],
): Promise<boolean> {
  const webhookUrl = getSlackWebhookUrl();

  if (!webhookUrl) {
    return false;
  }

  // Validate Slack Incoming Webhook URL before calling shared SSRF-protected helper
  if (!isValidSlackWebhookUrl(webhookUrl)) {
    console.warn("Blocked Slack notification to non-Slack webhook URL.");
    return false;
  }

  try {
    const response = await sendSlackWebhook(webhookUrl, { text, blocks });

    if (!response.ok) {
      console.error(
        `Slack Webhook error: ${response.status} ${response.statusText}`,
      );
      return false;
    }
    return true;
  } catch (error) {
    console.error("Error sending Slack notification:", error);
    return false;
  }
}
