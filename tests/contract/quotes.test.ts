import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Application } from "express";
import request from "supertest";
import jwt from "jsonwebtoken";

import { createApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/index.js";

const feeds = vi.hoisted(() => ({
  getActivity: vi.fn(),
  getComment: vi.fn(),
  updateActivityPartial: vi.fn(),
  updateComment: vi.fn(),
}));

vi.mock("../../src/services/stream.js", async (original) => ({
  ...(await original<object>()),
  streamClient: () => ({ feeds }),
}));

let app: Application;

const QUOTER = "quoter";
const AUTHOR = "author";
const tokenFor = (id: string) =>
  jwt.sign({ id, name: "Test", custom: {} }, process.env.jwtPrivateKey as string);
const gone = { metadata: { responseCode: 404 } };

/** Stream as it stands: each activity by id. Anything missing answers 404. */
function holds(activities: Record<string, Record<string, unknown>>) {
  feeds.getActivity.mockImplementation(async ({ id }: { id: string }) => {
    const activity = activities[id];
    if (!activity) throw gone;
    return { activity: { id, custom: {}, ...activity } };
  });
}

const quoteOfSparkle = { user: { id: QUOTER }, parent: { id: "target" } };
const target = (quotes?: unknown) => ({ user: { id: AUTHOR }, custom: { quotes } });

const record = (callerId: string, body: object) =>
  request(app).post("/api/quotes").set("x-auth-token", tokenFor(callerId)).send(body);
const remove = (callerId: string, body: object) =>
  request(app).delete("/api/quotes").set("x-auth-token", tokenFor(callerId)).send(body);

beforeAll(() => {
  loadConfig();
  app = createApp();
});

beforeEach(() => {
  vi.resetAllMocks();
});

describe("POST /api/quotes", () => {
  it("records a quote on somebody else's sparkle", async () => {
    holds({ quote: quoteOfSparkle, target: target(["earlier", 7]) });

    const res = await record(QUOTER, { quoteId: "quote" });

    expect(res.status).toBe(200);
    expect(feeds.updateActivityPartial).toHaveBeenCalledWith({
      id: "target",
      user_id: AUTHOR,
      set: { "custom.quotes": ["earlier", "quote"] },
    });
  });

  it("records a quote of a reply on the reply, keeping the rest of its custom", async () => {
    holds({ quote: { user: { id: QUOTER }, custom: { quoted_comment_id: "reply" } } });
    feeds.getComment.mockResolvedValue({
      comment: { user: { id: AUTHOR }, custom: { anonymous: true } },
    });

    await record(QUOTER, { quoteId: "quote" });

    expect(feeds.updateComment).toHaveBeenCalledWith({
      id: "reply",
      user_id: AUTHOR,
      custom: { anonymous: true, quotes: ["quote"] },
      skip_push: true,
    });
    expect(feeds.updateActivityPartial).not.toHaveBeenCalled();
  });

  it("records a quote only once", async () => {
    holds({ quote: quoteOfSparkle, target: target(["quote"]) });

    expect((await record(QUOTER, { quoteId: "quote" })).status).toBe(200);
    expect(feeds.updateActivityPartial).not.toHaveBeenCalled();
  });

  it("refuses a quote somebody else wrote", async () => {
    holds({ quote: quoteOfSparkle, target: target() });

    expect((await record("stranger", { quoteId: "quote" })).status).toBe(403);
    expect(feeds.updateActivityPartial).not.toHaveBeenCalled();
  });

  it("answers 404 for a quote that doesn't exist, and 200 when its target is gone", async () => {
    holds({ quote: quoteOfSparkle });

    expect((await record(QUOTER, { quoteId: "missing" })).status).toBe(404);
    expect((await record(QUOTER, { quoteId: "quote" })).status).toBe(200);
  });

  it("answers 502 when Stream doesn't answer", async () => {
    feeds.getActivity.mockRejectedValue(new Error("timeout"));

    expect((await record(QUOTER, { quoteId: "quote" })).status).toBe(502);
  });

  it("needs a signed-in account and a string id", async () => {
    expect((await request(app).post("/api/quotes").send({ quoteId: "quote" })).status).toBe(401);
    expect((await record(QUOTER, { quoteId: { $ne: null } })).status).toBe(400);
  });
});

describe("DELETE /api/quotes", () => {
  it("drops a deleted quote and keeps the others", async () => {
    holds({ target: target(["quote", "other"]) });

    const res = await remove(QUOTER, { quoteId: "quote", sparkleId: "target" });

    expect(res.status).toBe(200);
    expect(feeds.updateActivityPartial).toHaveBeenCalledWith({
      id: "target",
      user_id: AUTHOR,
      set: { "custom.quotes": ["other"] },
    });
  });

  it("won't let a stranger drop a quote that still exists", async () => {
    holds({ quote: quoteOfSparkle, target: target(["quote"]) });

    const res = await remove("stranger", { quoteId: "quote", sparkleId: "target" });

    expect(res.status).toBe(403);
    expect(feeds.updateActivityPartial).not.toHaveBeenCalled();
  });
});
