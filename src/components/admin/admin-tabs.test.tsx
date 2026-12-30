import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AdminTabs } from "./admin-tabs";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("./admin-platform-dashboard", () => ({ AdminPlatformSettings: () => null }));

afterEach(() => {
  cleanup();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

function renderPlatform() {
  return render(
    <AdminTabs
      activeTab="platform"
      isSuperAdmin
      usageLogs={[]}
      usageFilters={{ from: "", to: "", action: "", source: "" }}
      feedback={[]}
      feedbackFilters={{ category: "", status: "" }}
      newFeedbackCount={0}
      adminAgents={[]}
      featuredTeams={[]}
      communityAgents={[]}
      libraryTemplates={[]}
      userCredits={[]}
      platformStats={[]}
      mcpToolLogs={[]}
      mcpToolStats={[]}
      allMcpToolNames={[]}
    />
  );
}

// Card #1187 mock: on a phone the Admin tab strip is wider than the screen.
describe("AdminTabs on a narrow screen", () => {
  it("lets the strip scroll inside the page instead of running off it", () => {
    renderPlatform();
    const strip = screen.getByRole("tablist");
    expect(strip.className).toContain("overflow-x-auto");
    expect(strip.className).toContain("max-w-full");
    // Centred items overflow on both sides, and the left side can't be scrolled to.
    expect(strip.className).toContain("justify-start");
    expect(strip.className).not.toContain("justify-center");
  });

  it("scrolls the open tab into view", () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.textContent ?? "");
    };
    renderPlatform();
    expect(scrolled).toEqual(["Platform"]);
  });
});
