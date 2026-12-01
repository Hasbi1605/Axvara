// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { render } from "./setup/admin-render";
import GroupPromoManager from "@/components/admin/GroupPromoManager";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const state = {
  config: { enabled: true, slots: { morning: true, games: true, pedia: false, evening: true }, minGapSec: 60, dailyStarsCap: 8 },
  pause: null,
  businessDate: "2026-11-29",
  starsSpentToday: 4,
  groups: [
    { id: 1, chat_id: "-1001234567890", username: "grupsatu", title: "Grup Satu", mode: "forward", enabled: 1, notes: null,
      last_sent_at: null, last_status: null, last_error: null, consecutive_failures: 0, deleted_count: 0, disabled_reason: null, auto_switched_at: null, paid_stars: 2 },
    { id: 2, chat_id: "-1009999999999", username: null, title: "Grup Dua", mode: "text", enabled: 0, notes: "catatan", last_sent_at: null,
      last_status: "failed", last_error: "forbidden_chat", consecutive_failures: 3, deleted_count: 1, disabled_reason: "forbidden_chat", auto_switched_at: null },
  ],
  today: { morning: { sent: 2, pending: 1 }, games: {}, pedia: {}, evening: { failed: 1 } },
  recent: [{ id: 9, slot: "morning", group_id: 1, group_title: "Grup Satu", variant: "forward", status: "sent", error: null, updated_at: "2026-11-29T02:00:00.000Z", sent_at: "2026-11-29T02:00:00.000Z" }],
};

function stubFetch(postHandler?: (body: Record<string, unknown>) => Response) {
  const posts: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      return postHandler ? postHandler(body) : Response.json({ ok: true, ...state });
    }
    return Response.json(state);
  }));
  return posts;
}

describe("GroupPromoManager", () => {
  it("renders groups, status and today summary", async () => {
    stubFetch();
    render(<GroupPromoManager />);
    expect(await screen.findByTestId("group-1")).toBeTruthy();
    expect(screen.getByTestId("group-2")).toBeTruthy();
    expect(screen.getByText("Aktif", { selector: "span.inline-flex" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /@grupsatu/ }).getAttribute("href")).toBe("https://t.me/grupsatu");
    expect(within(screen.getByTestId("today-morning")).getByText("Terkirim:").nextElementSibling?.textContent).toBe("2");
  });

  it("posts update_group with new mode", async () => {
    const posts = stubFetch();
    const user = userEvent.setup();
    render(<GroupPromoManager />);
    await screen.findByTestId("group-1");
    await user.selectOptions(screen.getByLabelText("Mode untuk Grup Satu"), "en");
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({ action: "update_group", id: 1, mode: "en" });
  });

  it("shows Stars spend, badge and posts paid_stars on blur and Enter", async () => {
    const posts = stubFetch();
    const user = userEvent.setup();
    render(<GroupPromoManager />);
    await screen.findByTestId("group-1");
    expect(screen.getByTestId("stars-today").textContent).toContain("4 / 8");
    expect(within(screen.getByTestId("group-1")).getByText(/⭐ 2\/pesan/)).toBeTruthy();
    expect(within(screen.getByTestId("group-2")).queryByText(/⭐/)).toBeNull();
    const input = within(screen.getByTestId("group-1")).getByLabelText("Bayar Stars/pesan");
    await user.clear(input);
    await user.type(input, "5");
    await user.tab();
    await waitFor(() => expect(posts).toEqual([{ action: "update_group", id: 1, paid_stars: 5 }]));
    const input2 = within(screen.getByTestId("group-2")).getByLabelText("Bayar Stars/pesan");
    await user.clear(input2);
    await user.type(input2, "3{Enter}");
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toEqual({ action: "update_group", id: 2, paid_stars: 3 });
  });

  it("does not post an out-of-range paid_stars and saves dailyStarsCap with the config", async () => {
    const posts = stubFetch();
    const user = userEvent.setup();
    render(<GroupPromoManager />);
    await screen.findByTestId("group-1");
    const input = within(screen.getByTestId("group-1")).getByLabelText("Bayar Stars/pesan");
    await user.clear(input);
    await user.type(input, "11");
    await user.tab();
    expect(posts).toHaveLength(0);
    const cap = screen.getByLabelText(/Batas Stars harian/);
    await user.clear(cap);
    await user.type(cap, "20");
    await user.click(screen.getByRole("button", { name: "Simpan" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ action: "save_config", dailyStarsCap: 20, minGapSec: 60 });
  });

  it("toggles cta_channel per group via the switch", async () => {
    const posts = stubFetch();
    const user = userEvent.setup();
    render(<GroupPromoManager />);
    await screen.findByTestId("group-1");
    const sw = screen.getByRole("switch", { name: "Sebut channel di versi teks untuk Grup Satu" });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    await user.click(sw);
    await waitFor(() => expect(posts).toEqual([{ action: "update_group", id: 1, cta_channel: false }]));
  });

  it("toggles custom_emoji per group via its own switch", async () => {
    const posts = stubFetch();
    const user = userEvent.setup();
    render(<GroupPromoManager />);
    await screen.findByTestId("group-1");
    const sw = screen.getByRole("switch", { name: "Emoji animasi di versi teks untuk Grup Satu" });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    await user.click(sw);
    await waitFor(() => expect(posts).toEqual([{ action: "update_group", id: 1, custom_emoji: false }]));
  });

  it("posts pause with chosen hours", async () => {
    const posts = stubFetch();
    const user = userEvent.setup();
    render(<GroupPromoManager />);
    await screen.findByTestId("group-1");
    await user.selectOptions(screen.getByLabelText("Durasi jeda darurat"), "24");
    await user.click(screen.getByRole("button", { name: "Jeda" }));
    await waitFor(() => expect(posts).toEqual([{ action: "pause", hours: 24 }]));
  });

  it("shows the server error when add_group fails", async () => {
    const posts = stubFetch(() => Response.json({ error: "Grup tidak ditemukan oleh bot." }, { status: 400 }));
    const user = userEvent.setup();
    render(<GroupPromoManager />);
    await screen.findByTestId("group-1");
    await user.type(screen.getByLabelText(/@username atau chat id/), "@grupbaru");
    await user.click(screen.getByRole("button", { name: /Tambah grup/ }));
    expect(await screen.findByText("Grup tidak ditemukan oleh bot.")).toBeTruthy();
    expect(posts[0]).toEqual({ action: "add_group", username: "@grupbaru", mode: "forward" });
  });

  it("shows error state with retry when load fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "boom" }, { status: 500 })));
    render(<GroupPromoManager />);
    expect(await screen.findByText("boom")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Coba lagi" })).toBeTruthy();
  });
});
