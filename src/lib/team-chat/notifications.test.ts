import { describe, it, expect } from "vitest";
import { buildNotificationUrl } from "@/lib/notification-url";
import { buildNotificationEmail, selectSnippetSource, buildSnippet } from "@/lib/notification-email";

const base = {
  type: "team_chat_mention" as const,
  ideaId: "idea-1",
  commentId: null,
  taskId: null,
  discussionId: null,
  replyId: null,
  appUrl: "https://vibecodes.co.uk",
};

describe("team chat mention link", () => {
  it("opens the board with the chat open at the message", () => {
    expect(buildNotificationUrl({ ...base, teamChatMessageId: "m1" })).toBe(
      "https://vibecodes.co.uk/ideas/idea-1/board?chat=open&message=m1"
    );
  });

  it("still opens the chat when the message id is missing", () => {
    expect(buildNotificationUrl(base)).toBe("https://vibecodes.co.uk/ideas/idea-1/board?chat=open");
  });
});

describe("team chat mention email", () => {
  it("quotes the chat message and links to the chat", () => {
    const source = selectSnippetSource({
      type: "team_chat_mention",
      hasCommentId: false,
      hasTaskCommentId: false,
      hasReplyId: false,
      commentBody: null,
      replyBody: null,
      taskDescription: "should never be quoted",
      discussionBody: null,
      teamChatBody: "can you look at #42?",
    });
    expect(source).toEqual({ source: "team_chat", raw: "can you look at #42?" });

    const email = buildNotificationEmail({
      type: "team_chat_mention",
      actorName: "Sam",
      ideaTitle: "Northwind app",
      taskTitle: null,
      snippet: buildSnippet(source.raw),
      ctaUrl: "https://vibecodes.co.uk/ideas/idea-1/board?chat=open&message=m1",
      snippetSource: source.source,
    });
    expect(email!.subject).toBe('Sam mentioned you in team chat on "Northwind app"');
    expect(email!.html).toContain("can you look at #42?");
    expect(email!.html).toContain("Open Team Chat");
  });

  it("quotes nothing when the message was deleted", () => {
    const source = selectSnippetSource({
      type: "team_chat_mention",
      hasCommentId: false,
      hasTaskCommentId: false,
      hasReplyId: false,
      commentBody: null,
      replyBody: null,
      taskDescription: "never",
      discussionBody: null,
      teamChatBody: null,
    });
    expect(source.raw).toBeNull();
  });
});
