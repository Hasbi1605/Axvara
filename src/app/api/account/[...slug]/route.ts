import { NextResponse, type NextRequest } from "next/server";
import * as sessionRoute from "@/lib/buyer-account/routes/session";
import * as logoutRoute from "@/lib/buyer-account/routes/logout";
import * as profileRoute from "@/lib/buyer-account/routes/profile";
import * as pinRoute from "@/lib/buyer-account/routes/pin";
import * as pinResetRoute from "@/lib/buyer-account/routes/pin-reset";
import * as sessionsRoute from "@/lib/buyer-account/routes/sessions";
import * as telegramRoute from "@/lib/buyer-account/routes/telegram";
import * as walletRoute from "@/lib/buyer-account/routes/wallet";
import * as walletTopupRoute from "@/lib/buyer-account/routes/wallet-topup";
import * as walletTransferRoute from "@/lib/buyer-account/routes/wallet-transfer";
import * as walletWithdrawRoute from "@/lib/buyer-account/routes/wallet-withdraw";
import * as ordersRoute from "@/lib/buyer-account/routes/orders";
import * as ordersDetailRoute from "@/lib/buyer-account/routes/orders-detail";
import * as ordersClaimRoute from "@/lib/buyer-account/routes/orders-claim";
import * as ordersPayWalletRoute from "@/lib/buyer-account/routes/orders-pay-wallet";
import * as ordersPediaActionRoute from "@/lib/buyer-account/routes/orders-pedia-action";
import * as pediaMonitorRoute from "@/lib/buyer-account/routes/pedia-monitor";
import * as pediaTicketsRoute from "@/lib/buyer-account/routes/pedia-tickets";
import * as gamesPayWalletRoute from "@/lib/buyer-account/routes/games-pay-wallet";
import * as pediaPayWalletRoute from "@/lib/buyer-account/routes/pedia-pay-wallet";
import * as affiliateRoute from "@/lib/buyer-account/routes/affiliate";
import * as deleteRoute from "@/lib/buyer-account/routes/delete";

export const runtime = "edge";
export const dynamic = "force-dynamic";

type RouteHandler = (req: NextRequest) => Promise<Response> | Response;
type RouteModule = Partial<Record<"GET" | "POST" | "PATCH" | "DELETE", RouteHandler>>;

const ROUTES: Record<string, RouteModule> = {
  session: sessionRoute,
  logout: logoutRoute,
  profile: profileRoute,
  pin: pinRoute,
  "pin/reset": pinResetRoute,
  sessions: sessionsRoute,
  telegram: telegramRoute,
  wallet: walletRoute,
  "wallet/topup": walletTopupRoute,
  "wallet/transfer": walletTransferRoute,
  "wallet/withdraw": walletWithdrawRoute,
  orders: ordersRoute,
  "orders/detail": ordersDetailRoute,
  "orders/claim": ordersClaimRoute,
  "orders/pay-wallet": ordersPayWalletRoute,
  "orders/pedia-action": ordersPediaActionRoute,
  "pedia-monitor": pediaMonitorRoute,
  "pedia-tickets": pediaTicketsRoute,
  "games/pay-wallet": gamesPayWalletRoute,
  "pedia/pay-wallet": pediaPayWalletRoute,
  affiliate: affiliateRoute,
  delete: deleteRoute,
};

type RouteContext = { params: Promise<{ slug: string[] }> };

async function dispatch(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  req: NextRequest,
  ctx: RouteContext,
): Promise<Response> {
  const { slug } = await ctx.params;
  const key = Array.isArray(slug) ? slug.join("/") : "";
  const mod = ROUTES[key];
  if (!mod) {
    return NextResponse.json(
      { error: "not_found" },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
  const handler = mod[method];
  if (!handler) {
    return NextResponse.json(
      { error: "method_not_allowed" },
      { status: 405, headers: { "Cache-Control": "no-store" } },
    );
  }
  return handler(req);
}

export async function GET(req: NextRequest, ctx: RouteContext) {
  return dispatch("GET", req, ctx);
}

export async function POST(req: NextRequest, ctx: RouteContext) {
  return dispatch("POST", req, ctx);
}

export async function PATCH(req: NextRequest, ctx: RouteContext) {
  return dispatch("PATCH", req, ctx);
}

export async function DELETE(req: NextRequest, ctx: RouteContext) {
  return dispatch("DELETE", req, ctx);
}
