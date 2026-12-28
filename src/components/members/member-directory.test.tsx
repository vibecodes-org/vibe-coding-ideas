import { describe, it, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";

vi.mock("next/navigation", async () => (await import("@/test/fake-address")).navigationMock);
vi.mock("./member-card", () => ({ MemberCard: () => null }));

import { MemberDirectory } from "./member-directory";
import { arriveFromElsewhere, pushes, renderAt } from "@/test/fake-address";

function open(url: string) {
  renderAt(url, (params) => (
    <MemberDirectory
      members={[]}
      currentSearch={params.get("q") ?? ""}
      currentSort="newest"
      currentPage={1}
      totalPages={1}
      isAdmin={false}
      isSuperAdmin={false}
    />
  ));
}

const box = () => screen.getByPlaceholderText<HTMLInputElement>("Search members...");
const type = (value: string) => act(async () => void fireEvent.change(box(), { target: { value } }));
/** Awaited: the push it starts waits for its reply. */
const send = () => act(async () => void fireEvent.submit(box().closest("form")!));

afterEach(cleanup);

describe("MemberDirectory search box and the address", () => {
  it("follows the address when it changes from outside (Back, the Members link)", async () => {
    open("/members?q=sam");
    await arriveFromElsewhere("/members");
    expect(box().value).toBe("");
  });

  it("is not overwritten when its own search lands after more typing", async () => {
    open("/members");
    await type("sa");
    await send();
    await type("sam");
    await pushes[0].arrive();
    expect(box().value).toBe("sam");
  });
});
