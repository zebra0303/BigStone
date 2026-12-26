import { describe, it, expect, vi, beforeEach } from "vitest";

let mockWebhookUrl: string | null = null;
const mockSendSlackWebhook = vi.fn();

vi.mock("../../db/database", () => ({
  default: {
    prepare: () => ({
      get: () => (mockWebhookUrl ? { value: mockWebhookUrl } : undefined),
    }),
  },
}));

vi.mock("@zebra/core/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@zebra/core/server")>();
  return {
    ...actual,
    sendSlackWebhook: (...args: unknown[]) => mockSendSlackWebhook(...args),
  };
});

import { sendSlackNotification } from "../slack";

describe("sendSlackNotification via @zebra/core/server", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockWebhookUrl = null;
  });

  it("returns false when no webhook URL is configured", async () => {
    const ok = await sendSlackNotification("Hello");
    expect(ok).toBe(false);
    expect(mockSendSlackWebhook).not.toHaveBeenCalled();
  });

  it("blocks non-Slack and internal SSRF webhook URLs", async () => {
    mockWebhookUrl = "http://169.254.169.254/latest/meta-data/";
    expect(await sendSlackNotification("Hello")).toBe(false);
    expect(mockSendSlackWebhook).not.toHaveBeenCalled();

    mockWebhookUrl = "https://evil.example.com/services/T000/B000/XXX";
    expect(await sendSlackNotification("Hello")).toBe(false);
    expect(mockSendSlackWebhook).not.toHaveBeenCalled();
  });

  it("delegates valid Slack webhook URL to @zebra/core/server sendSlackWebhook", async () => {
    mockWebhookUrl =
      "https://hooks.slack.com/services/T00000000/B00000000/XXXX";
    mockSendSlackWebhook.mockResolvedValueOnce(
      new Response("ok", { status: 200 }),
    );

    const ok = await sendSlackNotification("Task due!", [{ type: "section" }]);
    expect(ok).toBe(true);
    expect(mockSendSlackWebhook).toHaveBeenCalledWith(mockWebhookUrl, {
      text: "Task due!",
      blocks: [{ type: "section" }],
    });
  });

  it("returns false when Slack returns a non-ok response", async () => {
    mockWebhookUrl =
      "https://hooks.slack.com/services/T00000000/B00000000/XXXX";
    mockSendSlackWebhook.mockResolvedValueOnce(
      new Response("error", { status: 500, statusText: "Server Error" }),
    );

    const ok = await sendSlackNotification("Task due!");
    expect(ok).toBe(false);
  });
});
