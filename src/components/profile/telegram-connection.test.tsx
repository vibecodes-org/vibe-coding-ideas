import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";


const actions = vi.hoisted(() => ({
  getTelegramStatus: vi.fn(),
  startTelegramConnect: vi.fn(),
  getTelegramConnectResult: vi.fn(),
  disconnectTelegram: vi.fn(),
  saveTelegramProjects: vi.fn(),
  getTelegramTeamCount: vi.fn(),
}));
vi.mock("@/actions/chat-apps", () => actions);
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/components/profile/qr-code", () => ({ QrCode: () => <div data-testid="qr" /> }));

import { toast } from "sonner";
import { TelegramDialog } from "./telegram-connection";
import { TelegramOnboardingLine } from "@/components/onboarding/telegram-onboarding-line";
import { TelegramPanelLine, telegramCountText, type TelegramPanelInfo } from "@/components/board/team-chat/telegram-panel-line";

const connected = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  connected: true,
  blocked: false,
  username: "ann",
  displayName: "Ann Lee",
  botUsername: "VibeBot",
  connectedAt: "2026-12-14T00:00:00Z",
  connectedBefore: true,
  projects: [{ id: "p1", title: "Alpha", on: true }, { id: "p2", title: "Beta", on: false }],
  ...over,
});
const notConnected = { enabled: true, connected: false, blocked: false, username: null, displayName: null, botUsername: "VibeBot", connectedAt: null, connectedBefore: false, projects: [] };

beforeEach(() => {
  vi.clearAllMocks();
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;
});

describe("TelegramDialog", () => {
  it("shows Loading, then the connected state with @name and the project switches", async () => {
    actions.getTelegramStatus.mockResolvedValue(connected());
    render(<TelegramDialog open onOpenChange={() => {}} />);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(await screen.findByText("@ann")).toBeInTheDocument();
    expect(screen.getByLabelText("Send Alpha to Telegram")).toBeChecked();
    expect(screen.getByLabelText("Send Beta to Telegram")).not.toBeChecked();
  });
  it("with no @name shows the display name, with no @ in front", async () => {
    actions.getTelegramStatus.mockResolvedValue(connected({ username: null }));
    render(<TelegramDialog open onOpenChange={() => {}} />);
    expect(await screen.findByText("Ann Lee")).toBeInTheDocument();
    expect(screen.queryByText("@Ann Lee")).not.toBeInTheDocument();
  });
  it("shows a failed load with a Try again button (not an empty box)", async () => {
    actions.getTelegramStatus.mockRejectedValue(new Error("x"));
    render(<TelegramDialog open onOpenChange={() => {}} />);
    expect(await screen.findByText("We couldn't load your Telegram settings.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
  it("not connected: makes a link and waits for Start", async () => {
    actions.getTelegramStatus.mockResolvedValue(notConnected);
    actions.startTelegramConnect.mockResolvedValue({ ok: true, url: "https://t.me/VibeBot?start=abc", expiresAt: "x" });
    actions.getTelegramConnectResult.mockResolvedValue({ status: "waiting" });
    render(<TelegramDialog open onOpenChange={() => {}} />);
    expect(await screen.findByTestId("qr")).toBeInTheDocument();
    expect(screen.getByText(/Press/)).toBeInTheDocument();
  });
  it("can't reach Telegram: says so plainly", async () => {
    actions.getTelegramStatus.mockResolvedValue(notConnected);
    actions.startTelegramConnect.mockResolvedValue({ ok: false, error: "x" });
    render(<TelegramDialog open onOpenChange={() => {}} />);
    expect(await screen.findByText(/couldn't reach Telegram just now/)).toBeInTheDocument();
  });
  it("blocked: shows the blocked message", async () => {
    actions.getTelegramStatus.mockResolvedValue(connected({ blocked: true }));
    render(<TelegramDialog open onOpenChange={() => {}} />);
    expect(await screen.findByText(/blocked the VibeCodes bot/)).toBeInTheDocument();
  });
  it("saves the switches that were turned off", async () => {
    actions.getTelegramStatus.mockResolvedValue(connected());
    actions.saveTelegramProjects.mockResolvedValue({ ok: true });
    render(<TelegramDialog open onOpenChange={() => {}} />);
    fireEvent.click(await screen.findByLabelText("Send Alpha to Telegram"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    // Only the one that changed is sent.
    await waitFor(() => expect(actions.saveTelegramProjects).toHaveBeenCalledWith([{ ideaId: "p1", on: false }]));
    expect(toast.success).toHaveBeenCalledWith("Saved");
  });
  const startWith = async (status: unknown, project?: { id: string; title: string }) => {
    actions.getTelegramStatus.mockResolvedValue(status);
    actions.startTelegramConnect.mockResolvedValue({ ok: true, url: "https://t.me/VibeBot?start=abc", expiresAt: "x" });
    actions.getTelegramConnectResult.mockResolvedValue({ status: "waiting" });
    render(<TelegramDialog open onOpenChange={() => {}} project={project} />);
    await screen.findByTestId("qr");
  };
  it.each([
    ["first, from a board", notConnected, { id: "p1", title: "Alpha" }, "Only Alpha will be switched on."],
    ["first, no board", notConnected, undefined, "All your projects start switched off."],
    ["again", { ...notConnected, connectedBefore: true }, undefined, "Your project switches come back as you left them."],
    ["again, from a board", { ...notConnected, connectedBefore: true }, { id: "p1", title: "Alpha" }, "and Alpha will be switched on."],
  ])("info box, %s", async (_n, status, project, text) => {
    await startWith(status, project);
    expect(document.body.textContent).toContain(text);
    expect(actions.startTelegramConnect).toHaveBeenCalledWith(project?.id);
  });
  it("keeps the project when a new code is asked for", async () => {
    actions.getTelegramStatus.mockResolvedValue(notConnected);
    actions.startTelegramConnect.mockResolvedValueOnce({ ok: false, error: "x" }).mockResolvedValue({ ok: true, url: "u", expiresAt: "x" });
    actions.getTelegramConnectResult.mockResolvedValue({ status: "waiting" });
    render(<TelegramDialog open onOpenChange={() => {}} project={{ id: "p1", title: "Alpha" }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await screen.findByTestId("qr");
    expect(actions.startTelegramConnect).toHaveBeenLastCalledWith("p1");
  });
  it("amber box while no project is on; goes when one is switched on; no box with no projects", async () => {
    actions.getTelegramStatus.mockResolvedValue(connected({ projects: [{ id: "p1", title: "Alpha", on: false }, { id: "p2", title: "Beta", on: false }] }));
    render(<TelegramDialog open onOpenChange={() => {}} />);
    expect(await screen.findByText(/All your projects are switched off, so nothing will reach you yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Send Alpha to Telegram"));
    expect(screen.queryByText(/nothing will reach you yet/)).not.toBeInTheDocument();
    expect(screen.getByText(/New projects start switched off\./)).toBeInTheDocument();
  });
  it("no projects: says so, without the amber box", async () => {
    actions.getTelegramStatus.mockResolvedValue(connected({ projects: [] }));
    render(<TelegramDialog open onOpenChange={() => {}} />);
    expect(await screen.findByText(/When you are, switch them on here\./)).toBeInTheDocument();
    expect(screen.queryByText(/nothing will reach you yet/)).not.toBeInTheDocument();
  });
  it("the disconnect question says the switches are kept", async () => {
    actions.getTelegramStatus.mockResolvedValue(connected());
    render(<TelegramDialog open onOpenChange={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    expect(await screen.findByText(/We keep your project switches/)).toBeInTheDocument();
  });
  it("a failed save shows an error toast", async () => {
    actions.getTelegramStatus.mockResolvedValue(connected());
    actions.saveTelegramProjects.mockResolvedValue({ ok: false, error: "Could not save. Please try again." });
    render(<TelegramDialog open onOpenChange={() => {}} />);
    fireEvent.click(await screen.findByLabelText("Send Alpha to Telegram"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Could not save. Please try again."));
  });
  it("a failed disconnect shows an error toast and stays connected", async () => {
    actions.getTelegramStatus.mockResolvedValue(connected());
    actions.disconnectTelegram.mockResolvedValue({ ok: false, error: "Could not disconnect. Please try again." });
    render(<TelegramDialog open onOpenChange={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    const buttons = await screen.findAllByRole("button", { name: "Disconnect" });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Could not disconnect. Please try again."));
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe("TelegramOnboardingLine", () => {
  it("shows nothing when Telegram is off or the check fails", async () => {
    actions.getTelegramStatus.mockResolvedValue({ enabled: false });
    const a = render(<TelegramOnboardingLine />);
    await waitFor(() => expect(actions.getTelegramStatus).toHaveBeenCalled());
    expect(a.container).toBeEmptyDOMElement();
    a.unmount();
    actions.getTelegramStatus.mockRejectedValue(new Error("x"));
    const b = render(<TelegramOnboardingLine />);
    await waitFor(() => expect(actions.getTelegramStatus).toHaveBeenCalledTimes(2));
    expect(b.container).toBeEmptyDOMElement();
  });
  it("offers Connect when not connected", async () => {
    actions.getTelegramStatus.mockResolvedValue(notConnected);
    render(<TelegramOnboardingLine />);
    expect(await screen.findByRole("button", { name: /Connect/ })).toBeInTheDocument();
  });
  it("connected: says Connected as @name, or the display name with no @", async () => {
    actions.getTelegramStatus.mockResolvedValue(connected());
    const a = render(<TelegramOnboardingLine />);
    expect(await screen.findByText("Connected as @ann")).toBeInTheDocument();
    a.unmount();
    actions.getTelegramStatus.mockResolvedValue(connected({ username: null }));
    render(<TelegramOnboardingLine />);
    expect(await screen.findByText("Connected as Ann Lee")).toBeInTheDocument();
  });
});

describe("TelegramPanelLine", () => {
  const info = (status: TelegramPanelInfo["status"]): TelegramPanelInfo => ({ status, count: 0, reload: vi.fn() });
  it("renders nothing without status", () => {
    const { container } = render(<TelegramPanelLine ideaId="p1" info={info(null)} />);
    expect(container).toBeEmptyDOMElement();
  });
  it("not connected: offers to get the messages on Telegram", () => {
    render(<TelegramPanelLine ideaId="p1" info={info(notConnected as never)} />);
    expect(screen.getByText("Get these messages on Telegram")).toBeInTheDocument();
  });
  it("connected, blocked, and switched off for this project each read differently", () => {
    const a = render(<TelegramPanelLine ideaId="p1" info={info(connected() as never)} />);
    expect(screen.getByText("Connected to Telegram")).toBeInTheDocument();
    a.unmount();
    const b = render(<TelegramPanelLine ideaId="p2" info={info(connected() as never)} />);
    expect(screen.getByText("Connected to Telegram, but off for this project")).toBeInTheDocument();
    b.unmount();
    render(<TelegramPanelLine ideaId="p1" info={info(connected({ blocked: true }) as never)} />);
    expect(screen.getByText("You've blocked our messages on Telegram")).toBeInTheDocument();
  });
  it("count text", () => {
    expect(telegramCountText(0)).toBe("");
    expect(telegramCountText(1)).toContain("1 of them also gets it on Telegram.");
    expect(telegramCountText(2)).toContain("2 of them also get it on Telegram.");
  });
});
