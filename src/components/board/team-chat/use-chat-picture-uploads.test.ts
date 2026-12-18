import { describe, it, expect } from "vitest";
import { uploadFailureText } from "./use-chat-picture-uploads";

describe("upload failure wording", () => {
  it("is the approved plain sentence and never carries a raw reason", () => {
    expect(uploadFailureText("roof.png")).toBe('Could not upload "roof.png".');
  });
});
