// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { render } from "./setup/admin-render";
import BotAutomationManager from "@/components/admin/BotAutomationManager";
import { ToastProvider } from "@/components/ui/Toast";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const LINK = "https://t.me/+AbCdEf123456";

function stubFetch(posts: Record<string, unknown>[], initial: Record<string, unknown> = {}) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/admin/bot/health") {
      return Response.json({
        bot_configured: true,
        bot_enabled: true,
        telegram_channel: {
          channelUsername: "axvaratech", channelTitle: "Axvara Official", forceSubEnabled: false, channelPromoEnabled: false,
          dmPromoEnabled: true, cacheTtlSeconds: 21600, welcomeEnabled: false, welcomeInviteLink: null, ...initial,
        },
      });
    }
    if (url === "/api/admin/telegram/channel" && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      if (body.action === "save") {
        return Response.json({ ok: true, dmPromoEnabled: body.dmPromoEnabled, config: { ...body, welcomeInviteLink: (initial.welcomeInviteLink as string | null) ?? null } });
      }
      if (body.action === "create_welcome_invite") {
        return Response.json({ ok: true, config: { channelUsername: "axvaratech", welcomeInviteLink: LINK } });
      }
      if (body.action === "post_welcome_pin") return Response.json({ ok: true, messageId: 12, pinned: true });
    }
    return Response.json({ ok: true });
  }));
}

describe("Admin UI — Welcome channel block", () => {
  it("saves the welcome switch instantly with welcomeEnabled in the payload", async () => {
    const posts: Record<string, unknown>[] = [];
    stubFetch(posts);
    const user = userEvent.setup();
    render(<ToastProvider><BotAutomationManager /></ToastProvider>);
    const sw = await screen.findByRole("switch", { name: "Welcome channel (sapaan DM + setujui otomatis)" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    await user.click(sw);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ action: "save", welcomeEnabled: true });
    await waitFor(() => expect(screen.getByRole("switch", { name: "Welcome channel (sapaan DM + setujui otomatis)" }).getAttribute("aria-checked")).toBe("true"));
  });

  it("creates the invite link, shows it, and copies it", async () => {
    const posts: Record<string, unknown>[] = [];
    stubFetch(posts);
    const user = userEvent.setup(); // user-event installs its own clipboard stub
    render(<ToastProvider><BotAutomationManager /></ToastProvider>);
    expect(await screen.findByText("Belum ada tautan undangan welcome.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Buat link undangan/i }));
    expect(await screen.findByText(LINK)).toBeTruthy();
    expect(posts.at(-1)).toEqual({ action: "create_welcome_invite" });
    await user.click(screen.getByRole("button", { name: /Salin/i }));
    expect(await navigator.clipboard.readText()).toBe(LINK);
  });

  it("asks for confirmation before posting and pinning the welcome message", async () => {
    const posts: Record<string, unknown>[] = [];
    stubFetch(posts, { welcomeInviteLink: LINK });
    const user = userEvent.setup();
    render(<ToastProvider><BotAutomationManager /></ToastProvider>);
    await user.click(await screen.findByRole("button", { name: /Kirim & pin posting welcome/i }));
    expect(posts.some((p) => p.action === "post_welcome_pin")).toBe(false);
    expect(await screen.findByText("Kirim & pin posting welcome?")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Kirim & pin" }));
    await waitFor(() => expect(posts.some((p) => p.action === "post_welcome_pin")).toBe(true));
    await waitFor(() => expect(screen.queryByText("Kirim & pin posting welcome?")).toBeNull());
  });

  it("displays webhook allowed_updates and warns when chat_join_request is missing", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/admin/bot/health") {
        return Response.json({
          bot_configured: true,
          bot_enabled: true,
          webhook: {
            url: "https://axvara.tech/api/telegram/webhook",
            pending_updates: 0,
            allowed_updates: ["message", "callback_query"],
            missing_updates: ["chat_join_request"],
          },
          telegram_channel: {
            channelUsername: "axvaratech", channelTitle: "Axvara Official", forceSubEnabled: true, channelPromoEnabled: true,
            dmPromoEnabled: false, cacheTtlSeconds: 21600, welcomeEnabled: true, welcomeInviteLink: LINK,
          },
        });
      }
      return Response.json({ ok: true });
    }));
    render(<ToastProvider><BotAutomationManager /></ToastProvider>);
    expect(await screen.findByText(/Update: message, callback_query/)).toBeTruthy();
    expect(screen.getByText(/Update belum terdaftar: chat_join_request/)).toBeTruthy();
  });
});
