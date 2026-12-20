import { describe, expect, it } from "vitest";
import {
  formatTicketStatus,
  isStaff,
  parseInboxPage,
  parseReply,
  parseReplyTo,
  parseTicketId,
  parseTelegramUserId,
  retryDelayMs,
} from "../src/domain.js";

describe("support bot domain helpers", () => {
  it("recognizes only configured staff IDs", () => {
    expect(isStaff("101", ["100", "101"])).toBe(true);
    expect(isStaff("1001", ["100", "101"])).toBe(false);
  });

  it("accepts valid positive ticket IDs and rejects invalid or overflowing IDs", () => {
    expect(parseTicketId("42")).toBe("42");
    expect(parseTicketId("0")).toBeNull();
    expect(parseTicketId("-2")).toBeNull();
    expect(parseTicketId("9223372036854775808")).toBeNull();
    expect(parseTicketId("4; DROP TABLE tickets")).toBeNull();
  });

  it("normalizes valid Telegram user IDs and rejects invalid IDs", () => {
    expect(parseTelegramUserId("00123")).toBe("123");
    expect(parseTelegramUserId("0")).toBeNull();
    expect(parseTelegramUserId("-2")).toBeNull();
    expect(parseTelegramUserId("9223372036854775808")).toBeNull();
    expect(parseTelegramUserId("123 extra")).toBeNull();
  });

  it("parses inbox pages and rejects malformed page arguments", () => {
    expect(parseInboxPage("")).toBe(1);
    expect(parseInboxPage("12")).toBe(12);
    expect(parseInboxPage("0")).toBeNull();
    expect(parseInboxPage("2 next")).toBeNull();
  });

  it("parses multiline replies without accepting an empty or oversized body", () => {
    expect(parseReply("42 Please check this.\nThank you.")).toEqual({
      ticketId: "42",
      body: "Please check this.\nThank you.",
    });
    expect(parseReply("42   ")).toBeNull();
    expect(parseReply(`42 ${"x".repeat(3501)}`)).toBeNull();
  });

  it("parses replies addressed to a specific ticket message", () => {
    expect(parseReplyTo("42 55 Please check this.\nThank you.")).toEqual({
      ticketId: "42",
      messageId: "55",
      body: "Please check this.\nThank you.",
    });
    expect(parseReplyTo("42 0 Answer")).toBeNull();
    expect(parseReplyTo("42 55   ")).toBeNull();
    expect(parseReplyTo(`42 55 ${"x".repeat(3501)}`)).toBeNull();
  });

  it("uses capped exponential retry delays", () => {
    expect(retryDelayMs(1)).toBe(5_000);
    expect(retryDelayMs(2)).toBe(10_000);
    expect(retryDelayMs(20)).toBe(3_600_000);
  });

  it("uses requester-safe status wording", () => {
    expect(formatTicketStatus("claimed")).toBe("being handled by a supporter");
    expect(formatTicketStatus("waiting")).toBe("waiting for your response");
  });
});
