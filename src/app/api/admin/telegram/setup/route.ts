import { isActiveQrisConfigured, activeQrisProvider } from "@/lib/payments/qris";
// POST /api/admin/telegram/setup — Set/update Telegram webhook
// Admin-authenticated. Does NOT expose bot token.

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { readJsonBody } from "@/lib/http-body";
import { setWebhook, getWebhookInfo, deleteWebhook, setMyCommands, canonicalWebhookUrl, missingRequiredWebhookUpdates } from "@/lib/telegram/api";

export const runtime = "edge";

export async function POST(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const bounded = await readJsonBody(request, 1_000);
  if (!bounded.ok) return bounded.response;
  const body = (bounded.data ?? {}) as { action?: string };
  // SITE_URL bisa kosong di worker (§16.4): `??` menghasilkan URL webhook relatif.
  const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const botToken = process.env.TELEGRAM_BOT_TOKEN;

  if (!botToken || !webhookSecret) {
    return NextResponse.json({ error: "bot_not_configured" }, { status: 503 });
  }

  const webhookUrl = canonicalWebhookUrl();

  if (body.action === "delete") {
    const result = await deleteWebhook();
    return NextResponse.json({ ok: result.ok, description: result.description });
  }

  // Default: set webhook + register commands
  const result = await setWebhook(webhookUrl, webhookSecret);
  await setMyCommands(); // Register /start, /katalog, /pesanan, /bantuan in menu
  return NextResponse.json({
    ok: result.ok,
    description: result.description,
    webhook_url: webhookUrl,
  });
}

export async function GET(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) {
    return NextResponse.json({
      configured: false,
      webhook: null,
    });
  }

  const info = await getWebhookInfo();
  return NextResponse.json({
    configured: true,
    webhook: info.ok ? {
      url: info.result?.url ?? "",
      pending_update_count: info.result?.pending_update_count ?? 0,
      last_error_message: info.result?.last_error_message ?? null,
      last_error_date: info.result?.last_error_date
        ? new Date(info.result.last_error_date * 1000).toISOString()
        : null,
      allowed_updates: info.result?.allowed_updates ?? null,
      missing_updates: missingRequiredWebhookUpdates(info.result?.allowed_updates),
    } : null,
    bot_enabled: process.env.TELEGRAM_BOT_ENABLED === "true",
    payment_enabled: isActiveQrisConfigured(),
    payment_provider: activeQrisProvider(),
    fulfillment_enabled: process.env.AUTO_FULFILLMENT_ENABLED === "true",
  });
}
