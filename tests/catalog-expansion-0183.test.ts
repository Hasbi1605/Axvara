import { readFileSync } from "node:fs";
import { Miniflare } from "miniflare";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createD1Fixture } from "./helpers/d1-fixture";
import { createDatabaseAccess } from "@/lib/db-access";
import { storebatDefaultDescription, storebatFamily } from "@/lib/storebat/families";
import { STOREBAT_COPY } from "@/lib/storebat/copy";
import { projectStorebatCatalog } from "@/lib/storebat/catalog";
import { tunvnFamilyForSupplierId } from "@/lib/tunvn/families";
import { aivaultFamily } from "@/lib/aivault/families";
import { projectAivaultCatalog } from "@/lib/aivault/catalog";
import { miraiCategoryForName, miraiFamily } from "@/lib/mirai/families";
import { MIRAI_COPY } from "@/lib/mirai/copy";
import { projectMiraiCatalog } from "@/lib/mirai/catalog";
import { parseAdminVariantCopy } from "@/lib/product-copy/format";
import { decideAllGroups } from "@/lib/product-groups";
import { getProductDetail, listActiveProducts } from "@/lib/catalog";

const MIGRATION_0183 = readFileSync("drizzle/migrations/0183_catalog_expansion_and_cleanup_20261205.sql", "utf8");

let fx: ReturnType<typeof createD1Fixture>;

beforeEach(() => {
  fx = createD1Fixture();
  vi.stubEnv("PRODUCT_VARIANTS_READ", "true");
  vi.stubEnv("STOREBAT_ENABLED", "true");
  vi.stubEnv("STOREBAT_API_KEY", "sb-key");
  vi.stubEnv("TUNVN_ENABLED", "true");
  vi.stubEnv("TUNVN_API_KEY", "tunvn-key");
  vi.stubEnv("AIVAULT_ENABLED", "true");
  vi.stubEnv("AIVAULT_API_KEY", "av-key");
  vi.stubEnv("MIRAI_ENABLED", "true");
  vi.stubEnv("MIRAI_API_KEY", "mr-key");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("No external network calls in fixture tests"); }));
});

afterEach(() => {
  fx.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const PRODUCTION_LIKE_SEED = `
  INSERT OR IGNORE INTO categories(id, name, slug, sort_order) VALUES
    (1, 'AI & Chatbot', 'ai-chatbot', 1),
    (2, 'Streaming & Hiburan', 'streaming-hiburan', 2),
    (3, 'Produktivitas & Office', 'produktivitas-office', 3),
    (5, 'Desain & Video', 'desain-video', 5),
    (6, 'Developer & Tools', 'developer-tools', 6);
  INSERT OR REPLACE INTO crypto_market_snapshot(id, fx_rate_text, updated_at)
    VALUES (1, '18459.27', datetime('now'));

  -- Existing products across WR, SK, TUNVN, AIVault, StoreBat, Mirai
  INSERT INTO products(id, category_id, name, slug, description, description_en, price, stock, is_active, telegram_enabled, source, wr_product_id, sk_product_id, storebat_family, tunvn_family, aivault_family, mirai_family, image_url, images, sort_order) VALUES
    (19, 6, 'HMA VPN', 'hma-vpn', 'HMA WR', 'HMA WR EN', 7500, 0, 0, 1, 'warung_rebahan', '69282bbf-045f-11f1-bf18-bc241112a182', NULL, NULL, NULL, NULL, NULL, '/r2/products/035521e8cc2a7b99ea8cb73c60ba4992.webp', '["/r2/products/035521e8cc2a7b99ea8cb73c60ba4992.webp"]', 1220),
    (22, 3, 'Office365 Lifetime', 'office365-lifetime', 'Office WR', 'Office WR EN', 37500, 15, 0, 1, 'warung_rebahan', 'c441a93f-045c-11f1-bf18-bc241112a182', NULL, NULL, NULL, NULL, NULL, '/r2/products/office.webp', '["/r2/products/office.webp"]', 800),
    (23, 6, 'Windows 10 / 11 Pro', 'windows-10-11-pro', 'Windows WR', 'Windows WR EN', 37500, 1, 1, 1, 'warung_rebahan', '18b9a23f-045e-11f1-bf18-bc241112a182', NULL, NULL, NULL, NULL, NULL, '/r2/products/95e51c8d165b8e9e03072d22f78fc087.webp', '["/r2/products/95e51c8d165b8e9e03072d22f78fc087.webp"]', 1280),
    (36, 6, 'Surfshark VPN', 'surfshark-vpn', 'Surfshark WR', 'Surfshark WR EN', 5500, -1, 1, 1, 'warung_rebahan', 'b3526693-0460-11f1-bf18-bc241112a182', NULL, NULL, NULL, NULL, NULL, '/r2/products/62292fdfb8dc12fbb0c938763146dfc6.webp', '["/r2/products/62292fdfb8dc12fbb0c938763146dfc6.webp"]', 1230),
    (62, 3, 'Zoom Meetings Pro', 'zoom-meetings-pro-sk', 'Zoom SK', 'Zoom SK EN', 4000, 7, 1, 1, 'manual', NULL, '2', NULL, NULL, NULL, NULL, '/r2/products/zoom.webp', '["/r2/products/zoom.webp"]', 560),
    (76, 5, 'Capcut', 'capcut-sk', 'CapCut SK', 'CapCut SK EN', 5500, 100, 1, 1, 'manual', NULL, '10', NULL, NULL, NULL, NULL, '/r2/products/capcut.webp', '["/r2/products/capcut.webp"]', 1040),
    (82, 6, 'HideMyAss VPN', 'hidemyass-vpn-sk', 'HMA SK', 'HMA SK EN', 6500, 4, 0, 1, 'manual', NULL, '28', NULL, NULL, NULL, NULL, '/r2/products/035521e8cc2a7b99ea8cb73c60ba4992.webp', '["/r2/products/035521e8cc2a7b99ea8cb73c60ba4992.webp"]', 1220),
    (107, 6, 'Nord VPN', 'nord-vpn-sk', 'Nord SK', 'Nord SK EN', 7000, 0, 1, 1, 'manual', NULL, '41', NULL, NULL, NULL, NULL, '/r2/products/d310316331e6973275748f9adcd4db83.webp', '["/r2/products/d310316331e6973275748f9adcd4db83.webp"]', 1250),
    (123, 5, 'CapCut Pro', 'capcut-pro-tunvn', 'CapCut TV', 'CapCut TV EN', 34600, 33, 1, 1, 'manual', NULL, NULL, NULL, 'capcut', NULL, NULL, '/r2/products/2708207331348e3492ef707bf9beffc8.webp', '["/r2/products/2708207331348e3492ef707bf9beffc8.webp"]', 1040),
    (126, 1, 'ElevenLabs', 'elevenlabs-tunvn', 'ElevenLabs TV', 'ElevenLabs TV EN', 95800, 0, 1, 1, 'manual', NULL, NULL, NULL, 'elevenlabs', NULL, NULL, '/r2/products/61ec0f6a7e7282b07ff83e0519cf850e.webp', '["/r2/products/61ec0f6a7e7282b07ff83e0519cf850e.webp"]', 60),
    (130, 6, 'HMA VPN', 'hma-vpn-tunvn', 'HMA TV', 'HMA TV EN', 5600, 0, 1, 1, 'manual', NULL, NULL, NULL, 'hma', NULL, NULL, '/r2/products/035521e8cc2a7b99ea8cb73c60ba4992.webp', NULL, 1220),
    (382, 6, 'Proton VPN Plus (14–28 Days)', 'proton-vpn-plus-14-28-days-607a572e-av', 'Proton AV', 'Proton AV EN', 17400, 0, 1, 1, 'manual', NULL, NULL, NULL, NULL, 'service:service_proton_vpn', NULL, '/r2/products/eb3f656d67def67ee72c35baf41544ab.webp', '["/r2/products/eb3f656d67def67ee72c35baf41544ab.webp"]', 1260),
    (385, 3, 'Airtable', 'airtable-sb', 'Airtable ID', 'Airtable EN', 99100, 21, 0, 1, 'manual', NULL, NULL, 'airtable', NULL, NULL, NULL, '/r2/products/fc33b7151ba170e79152aeb7b700fd05.webp', NULL, 810),
    (389, 5, 'Autodesk Admin', 'autodesk-sb', 'Autodesk ID', 'Autodesk EN', 161400, 8, 0, 1, 'manual', NULL, NULL, 'autodesk', NULL, NULL, NULL, '/r2/products/5bea4e50f0309deda179982af123302e.webp', NULL, 1110),
    (394, 1, 'ChatGPT Plus Private', 'chatgpt-plus-sb', 'ChatGPT SB', 'ChatGPT SB EN', 86900, 0, 1, 1, 'manual', NULL, NULL, 'chatgpt-plus', NULL, NULL, NULL, '/r2/products/f87f491ee2f9034845db18eb08c9236d.webp', NULL, 30),
    (399, 3, 'Duolingo Super', 'duolingo-sb', 'Duolingo SB', 'Duolingo SB EN', 12500, 0, 1, 1, 'manual', NULL, NULL, 'duolingo', NULL, NULL, NULL, '/r2/products/2de7b838e34432f6ec7a8129c1a4d210.webp', NULL, 580),
    (400, 1, 'ElevenLabs', 'elevenlabs-sb', 'ElevenLabs SB', 'ElevenLabs SB EN', 1241200, 0, 1, 1, 'manual', NULL, NULL, 'elevenlabs', NULL, NULL, NULL, '/r2/products/61ec0f6a7e7282b07ff83e0519cf850e.webp', NULL, 60),
    (405, 5, 'Framer Pro', 'framer-sb', 'Framer ID', 'Framer EN', 248100, 51, 0, 1, 'manual', NULL, NULL, 'framer', NULL, NULL, NULL, '/r2/products/53994e3e31f04f3cedb76ee9ff69454e.webp', NULL, 1120),
    (407, 1, 'Google AI / Gemini', 'gemini-sb', 'Gemini SB', 'Gemini SB EN', 29100, 0, 1, 1, 'manual', NULL, NULL, 'gemini', NULL, NULL, NULL, '/r2/products/e70b9785ae5bc56ecdc0f945ee70be55.webp', NULL, 10),
    (418, 6, 'Lovable Pro', 'lovable-sb', 'Lovable ID', 'Lovable EN', 1241200, 3, 0, 1, 'manual', NULL, NULL, 'lovable', NULL, NULL, NULL, '/r2/products/ed1c0bd98ee27efbd4ab1e435fee5fbc.webp', NULL, 1380),
    (420, 1, 'Manus Pro', 'manus-sb', 'Manus ID', 'Manus EN', 1241200, 2, 0, 1, 'manual', NULL, NULL, 'manus', NULL, NULL, NULL, '/r2/products/fd4398f4ee87a875ea9d4c410ac26f2c.webp', NULL, 190),
    (424, 5, 'Mobbin', 'mobbin-sb', 'Mobbin ID', 'Mobbin EN', 248100, 21, 0, 1, 'manual', NULL, NULL, 'mobbin', NULL, NULL, NULL, '/r2/products/da160d1657deab9bfa3a2471b9f25c7d.webp', NULL, 1150),
    (426, 6, 'n8n Starter', 'n8n-sb', 'n8n ID', 'n8n EN', 471500, 10, 0, 1, 'manual', NULL, NULL, 'n8n', NULL, NULL, NULL, '/r2/products/b77d10017e9a3b8195bdb3d96e576e13.webp', NULL, 1390),
    (429, 6, 'OpenRouter Credit', 'openrouter-sb', 'OpenRouter ID', 'OpenRouter EN', 1489500, 2, 0, 1, 'manual', NULL, NULL, 'openrouter', NULL, NULL, NULL, '/r2/products/756b90390b67e78d1fb5266fdab42aaa.webp', NULL, 1400),
    (436, 6, 'Railway Hobby', 'railway-sb', 'Railway ID', 'Railway EN', 223300, 12, 0, 1, 'manual', NULL, NULL, 'railway', NULL, NULL, NULL, '/r2/products/24a1cc1a353c200324f712db5bc15daa.webp', NULL, 1420),
    (440, 5, 'Runway Pro', 'runway-sb', 'Runway ID', 'Runway EN', 1241200, 11, 0, 1, 'manual', NULL, NULL, 'runway', NULL, NULL, NULL, '/r2/products/6085c276d7787e802ebbb7e26b2834b7.webp', NULL, 1160),
    (441, 3, 'Scribd Premium', 'scribd-sb', 'Scribd SB', 'Scribd SB EN', 41300, 0, 1, 1, 'manual', NULL, NULL, 'scribd', NULL, NULL, NULL, '/r2/products/a24144ef13fa6f1716e5d9c9f612aa80.webp', NULL, 620),
    (450, 6, 'Warp Build', 'warp-sb', 'Kupon Warp Build 1 tahun.\n- Wajib kartu kredit valid dan redeem maksimal 7 hari', '1-year Warp Build coupon.\n- Valid credit card required; must redeem within 7 days', 198400, 32, 0, 1, 'manual', NULL, NULL, 'warp', NULL, NULL, NULL, '/r2/products/183c19a6edbd4e1b1074234f2dd0dbd0.webp', NULL, 1480),
    (454, 1, 'API Claude Token', 'api-claude-token-mr', 'Mirai Claude ID', 'Mirai Claude EN', 6900, 0, 0, 1, 'manual', NULL, NULL, NULL, NULL, NULL, 'claude', '/r2/products/6b3418cf186ff85db47cc042c2f59ad9.webp', NULL, 210),
    (455, 1, 'API GPT + Claude Token', 'api-gpt-claude-token-mr', 'Mirai Full ID', 'Mirai Full EN', 7300, 0, 0, 1, 'manual', NULL, NULL, NULL, NULL, NULL, 'full', '/r2/products/d09170bb829405d48d95ed9c7b9ea613.webp', NULL, 220),
    (456, 1, 'API GPT Token', 'api-gpt-token-mr', 'Mirai GPT ID', 'Mirai GPT EN', 6400, 0, 0, 1, 'manual', NULL, NULL, NULL, NULL, NULL, 'gpt', '/r2/products/f87f491ee2f9034845db18eb08c9236d.webp', NULL, 230),
    (457, 1, 'API Model China Token', 'api-model-china-token-mr', 'Mirai TAU ID', 'Mirai TAU EN', 18200, 0, 0, 1, 'manual', NULL, NULL, NULL, NULL, NULL, 'tau', '/r2/products/293b85da8d371b02c13c4ad854df2220.webp', NULL, 240),
    (51964, 1, 'ChatGPT Plus Private', 'product-145-sb', 'ChatGPT Business SB', 'ChatGPT Business SB EN', 221600, 0, 1, 1, 'manual', NULL, NULL, 'product:145', NULL, NULL, NULL, '/r2/products/f87f491ee2f9034845db18eb08c9236d.webp', NULL, 30),
    (51968, 1, 'Google AI / Gemini', 'gemini-plus-sb', 'Gemini Plus SB', 'Gemini Plus SB EN', 16200, 0, 1, 1, 'manual', NULL, NULL, 'product:117', NULL, NULL, NULL, '/r2/products/e70b9785ae5bc56ecdc0f945ee70be55.webp', NULL, 10),
    (51979, 3, 'Windows 11 Pro  Key', 'product-151-sb', '${storebatDefaultDescription("Windows 11 Pro  Key")}', NULL, 52200, 0, 0, 1, 'manual', NULL, NULL, 'product:151', NULL, NULL, NULL, NULL, NULL, 1020),
    (51981, 6, 'Surfshark VPN 2M(FW)', 'surfshark-vpn-2m-fw-tunvn', 'Surfshark VPN 2M(FW). Pilih varian sesuai kebutuhan; garansi mengikuti varian. Stok dan harga dapat berubah.', NULL, 47200, 0, 0, 1, 'manual', NULL, NULL, NULL, 'p123', NULL, NULL, NULL, NULL, 1510),
    (51992, 6, 'Proton VPN Plus (1 Year)', 'proton-vpn-plus-1-year-8f580c3d-av', 'Proton VPN Plus (1 Year). Pilih varian sesuai kebutuhan; garansi mengikuti varian. Stok dan harga dapat berubah.', NULL, 86900, 0, 0, 1, 'manual', NULL, NULL, NULL, NULL, 'service:service_proton_vpn_1y', NULL, NULL, NULL, 1520),
    (51993, 6, 'NordVPN (1 Month)', 'nordvpn-1-month-a0a4c03a-av', 'NordVPN (1 Month). Pilih varian sesuai kebutuhan; garansi mengikuti varian. Stok dan harga dapat berubah.', NULL, 32300, 0, 0, 1, 'manual', NULL, NULL, NULL, NULL, 'service:service_nord_vpn_1m', NULL, NULL, NULL, 1530),
    (51995, 1, 'Claude Subscription 20x $100 · 30D', 'claude-subscription-20x-100-30d-f187f63f-mr', 'Claude Subscription 20x $100 · 30D. Pilih varian sesuai kebutuhan kuota dan masa aktif; aktivasi memakai redeem code setelah pembayaran lunas.', NULL, 72600, 0, 0, 1, 'manual', NULL, NULL, NULL, NULL, NULL, 'package:CLAUDESUB_100', NULL, NULL, 280),
    (51996, 1, 'Claude Subscription 20x $500 · 30D', 'claude-subscription-20x-500-30d-b4ff41b3-mr', 'Claude Subscription 20x $500 · 30D. Pilih varian sesuai kebutuhan kuota dan masa aktif; aktivasi memakai redeem code setelah pembayaran lunas.', NULL, 344800, 0, 0, 1, 'manual', NULL, NULL, NULL, NULL, NULL, 'package:CLAUDESUB_500', NULL, NULL, 290),
    (51997, 1, 'Claude Subscription 20x $1000 · 30D', 'claude-subscription-20x-1000-30d-4808599d-mr', 'Claude Subscription 20x $1000 · 30D. Pilih varian sesuai kebutuhan kuota dan masa aktif; aktivasi memakai redeem code setelah pembayaran lunas.', NULL, 635100, 0, 0, 1, 'manual', NULL, NULL, NULL, NULL, NULL, 'package:CLAUDESUB_1000', NULL, NULL, 300),
    (51998, 3, 'Codex Subscription 20x $100 · 30D', 'codex-subscription-20x-100-30d-9cb35634-mr', 'Codex Subscription 20x $100 · 30D. Pilih varian sesuai kebutuhan kuota dan masa aktif; aktivasi memakai redeem code setelah pembayaran lunas.', NULL, 54500, 0, 0, 1, 'manual', NULL, NULL, NULL, NULL, NULL, 'package:GPTSUB_100', NULL, NULL, 1610),
    (51999, 3, 'Codex Subscription 20x $500 · 30D', 'codex-subscription-20x-500-30d-6167d628-mr', 'Codex Subscription 20x $500 · 30D. Pilih varian sesuai kebutuhan kuota dan masa aktif; aktivasi memakai redeem code setelah pembayaran lunas.', NULL, 263100, 0, 0, 1, 'manual', NULL, NULL, NULL, NULL, NULL, 'package:GPTSUB_500', NULL, NULL, 1620),
    (52000, 3, 'Codex Subscription 20x $1000 · 30D', 'codex-subscription-20x-1000-30d-b250684c-mr', 'Codex Subscription 20x $1000 · 30D. Pilih varian sesuai kebutuhan kuota dan masa aktif; aktivasi memakai redeem code setelah pembayaran lunas.', NULL, 499000, 0, 0, 1, 'manual', NULL, NULL, NULL, NULL, NULL, 'package:GPTSUB_1000', NULL, NULL, 1630),
    (52003, 3, 'pdf2go 1 years premuim', 'product-162-sb', '${storebatDefaultDescription("pdf2go 1 years premuim")}', NULL, 8700, 0, 0, 1, 'manual', NULL, NULL, 'product:162', NULL, NULL, NULL, NULL, NULL, 1650);

  -- Variants
  INSERT INTO product_variants(id, product_id, sku, label, price, stock, min_qty, max_qty, is_active, sort_order, fulfillment_mode, wr_variant_id, sk_variant_id, storebat_product_id, storebat_markup_percent, storebat_cost_usd, storebat_fx_idr_per_usd, tunvn_source_product_id, aivault_service_id, mirai_package_code, duration_value, duration_unit, warranty_type, admin_terms, admin_terms_en) VALUES
    (40, 19, 'WR-7B656DD0045F11F1BF18BC24', 'Premium', 9000, 57, 1, NULL, 0, 0, 'manual', '7b656dd0-045f-11f1-bf18-bc241112a182', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 30, 'day', 'limited', NULL, NULL),
    (5642, 19, 'WR-J3FD18F7C7B814A21C744CC17FC49', '30 Hari', 7500, -1, 1, NULL, 1, 1, 'manual', 'jaspay:hma:', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 30, 'day', 'none', NULL, NULL),
    (48, 23, 'WR-84C81D22045E11F1BF18BC24', 'No Garansi', 37500, 1, 1, NULL, 1, 0, 'manual', '84c81d22-045e-11f1-bf18-bc241112a182', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'lifetime', 'none', NULL, NULL),
    (5652, 36, 'WR-J61BBF56D29DF484072FFD77CC4E6', '7 Hari Private (No Garansi)', 5500, -1, 1, NULL, 1, 0, 'manual', 'jaspay:surfshark:', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 7, 'day', 'none', NULL, NULL),
    (145, 82, 'SK-66', '1 Bulan Sharing', 6500, 4, 1, NULL, 1, 0, 'manual', NULL, '66', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (249, 82, 'SK-15721', '1 Bulan Private', 6000, 0, 1, NULL, 1, 1, 'manual', NULL, '15721', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (146, 62, 'SK-21', 'Akun Sendiri 2 Minggu', 15000, 0, 1, NULL, 1, 0, 'manual', NULL, '21', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (184, 76, 'SK-5398', '28 Hari', 7500, 0, 1, NULL, 1, 0, 'manual', NULL, '5398', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (7644, 130, 'TUNVN-103', 'Key 30 Hari', 5600, 0, 1, NULL, 1, 1, 'manual', NULL, NULL, NULL, NULL, NULL, NULL, 103, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (572270, 123, 'TUNVN-121', 'Pro 6 Hari (Full Garansi)', 5500, 82, 1, NULL, 0, 6, 'manual', NULL, NULL, NULL, NULL, NULL, NULL, 121, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (2137319, 51981, 'TUNVN-123', 'Surfshark VPN 2M(FW)', 47200, 20, 1, NULL, 0, 1, 'manual', NULL, NULL, NULL, NULL, NULL, NULL, 123, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (833463, 51964, 'SB-145', 'Business 1 Bulan (Garansi · Email Sendiri)', 221600, 14, 1, 100, 0, 0, 'manual', NULL, NULL, 145, 35, 10, 18459.27, NULL, NULL, NULL, 1, 'month', 'full', NULL, NULL),
    (100490, 407, 'SB-137', 'CDK Google AI Pro - 12 Bulan', 29100, 0, 1, 100, 1, 2, 'manual', NULL, NULL, 137, 35, 1.1, 18459.27, NULL, NULL, NULL, 12, 'month', 'none', NULL, NULL),
    (999186, 51968, 'SB-117', 'Gemini Plus - 6 Bulan', 16200, 0, 1, 100, 1, 0, 'manual', NULL, NULL, 117, 35, 0.45, 18459.27, NULL, NULL, NULL, 6, 'month', 'none', NULL, NULL),
    (34550, 441, 'SB-30', 'Premium 1 Bulan', 41300, 0, 1, 100, 1, 0, 'manual', NULL, NULL, 30, 35, 1.66, 18459.27, NULL, NULL, NULL, 1, 'month', 'full', NULL, NULL),
    (34568, 399, 'SB-50', 'Super 12 Bulan', 12500, 0, 1, 100, 1, 0, 'manual', NULL, NULL, 50, 35, 0.5, 18459.27, NULL, NULL, NULL, 12, 'month', 'none', NULL, NULL),
    (504325, 394, 'SB-143', 'Plus 1 Bulan (Garansi 20 Hari)', 148800, 0, 1, 100, 1, 2, 'manual', NULL, NULL, 143, 35, 5.99, 18459.27, NULL, NULL, NULL, 1, 'month', 'limited', NULL, NULL),
    (34534, 400, 'SB-2', 'Creator 12 Bulan', 1241200, 8, 1, 100, 0, 0, 'manual', NULL, NULL, 2, 35, 49.99, 18459.27, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (34585, 400, 'SB-73', 'Free 10k Kredit', 12200, 0, 1, 100, 0, 1, 'manual', NULL, NULL, 73, 35, 0.49, 18459.27, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (34536, 418, 'SB-4', 'Pro 12 Bulan', 1241200, 3, 1, 100, 0, 0, 'manual', NULL, NULL, 4, 35, 49.99, 18459.27, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (34538, 405, 'SB-7', 'Pro 12 Bulan', 248100, 51, 1, 100, 0, 0, 'manual', NULL, NULL, 7, 35, 9.99, 18459.27, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (34541, 424, 'SB-11', '10x Seat 12 Bulan', 248100, 21, 1, 100, 0, 0, 'manual', NULL, NULL, 11, 35, 9.99, 18459.27, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (34545, 450, 'SB-16', '12 Bulan', 198400, 32, 1, 100, 0, 0, 'manual', NULL, NULL, 16, 35, 7.99, 18459.27, NULL, NULL, NULL, NULL, NULL, 'none', 'Aturan pakai:\n- Kode wajib di-redeem dalam 7 hari setelah pembelian.\nGaransi:\n- Garansi penuh masa aktif bila diaktifkan dengan data valid dalam 7 hari.', 'Usage rules:\n- Code must be redeemed within 7 days of purchase.\nWarranty:\n- Full warranty when redeemed properly within 7 days.'),
    (34549, 426, 'SB-27', 'Starter 12 Bulan', 471500, 10, 1, 100, 0, 0, 'manual', NULL, NULL, 27, 35, 18.99, 18459.27, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (34571, 389, 'SB-53', 'Admin Dashboard (3000 Undangan)', 161400, 8, 1, 100, 0, 0, 'manual', NULL, NULL, 53, 35, 6.5, 18459.27, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (34588, 385, 'SB-76', '12 Bulan', 99100, 21, 1, 100, 0, 0, 'manual', NULL, NULL, 76, 35, 3.99, 18459.27, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (34589, 440, 'SB-77', 'Pro 12 Bulan', 1241200, 11, 1, 100, 0, 0, 'manual', NULL, NULL, 77, 35, 49.99, 18459.27, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (34595, 420, 'SB-86', 'Pro 12 Bulan', 1241200, 2, 1, 100, 0, 0, 'manual', NULL, NULL, 86, 35, 49.99, 18459.27, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (34596, 436, 'SB-87', 'Hobby 12 Bulan', 223300, 12, 1, 100, 0, 0, 'manual', NULL, NULL, 87, 35, 8.99, 18459.27, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (34623, 429, 'SB-138', 'Kredit $100 + 1 Tahun 0% Fee', 1489500, 2, 1, 100, 0, 0, 'manual', NULL, NULL, 138, 35, 59.99, 18459.27, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (1910908, 51979, 'SB-151', 'Windows 11 Pro  Key', 52200, 4, 1, 100, 0, 0, 'manual', NULL, NULL, 151, 35, 2.1, 18459.27, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (2932827, 52003, 'SB-162', 'pdf2go 1 years premuim', 8700, 100, 1, 100, 0, 0, 'manual', NULL, NULL, 162, 35, 0.35, 18459.27, NULL, NULL, NULL, NULL, NULL, 'none', NULL, NULL),
    (2374277, 51992, 'AV-service_proton_vpn_1y', 'Proton VPN Plus (1 Year)', 86900, 0, 1, 100, 0, 0, 'manual', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'service_proton_vpn_1y', NULL, NULL, NULL, 'none', NULL, NULL),
    (2376977, 51993, 'AV-service_nord_vpn_1m', 'NordVPN (1 Month)', 32300, 0, 1, 100, 0, 0, 'manual', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'service_nord_vpn_1m', NULL, NULL, NULL, 'none', NULL, NULL),
    (34628, 454, 'MR-CLAUDE_10M', '10M Token · 1 Hari', 6900, -1, 1, 100, 0, 10001, 'manual', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'CLAUDE_10M', 1, 'day', 'none', NULL, NULL),
    (34629, 455, 'MR-FULL_10M', '10M Token · 1 Hari', 7300, -1, 1, 100, 0, 10001, 'manual', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'FULL_10M', 1, 'day', 'none', NULL, NULL),
    (34630, 456, 'MR-GPT_10M', '10M Token · 1 Hari', 6400, -1, 1, 100, 0, 10001, 'manual', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'GPT_10M', 1, 'day', 'none', NULL, NULL),
    (34634, 457, 'MR-TAU_50M', '50M Token · 2 Hari', 18200, -1, 1, 100, 0, 50002, 'manual', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'TAU_50M', 2, 'day', 'none', NULL, NULL),
    (2491685, 51995, 'MR-CLAUDESUB_100', '100M Token · 30 Hari', 72600, -1, 1, 50, 0, 100030, 'manual', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'CLAUDESUB_100', 30, 'day', 'none', NULL, NULL),
    (2491691, 51996, 'MR-CLAUDESUB_500', '500M Token · 30 Hari', 344800, -1, 1, 50, 0, 500030, 'manual', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'CLAUDESUB_500', 30, 'day', 'none', NULL, NULL),
    (2491693, 51997, 'MR-CLAUDESUB_1000', '1B Token · 30 Hari', 635100, -1, 1, 50, 0, 1000030, 'manual', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'CLAUDESUB_1000', 30, 'day', 'none', NULL, NULL),
    (2491686, 51998, 'MR-GPTSUB_100', '100M Token · 30 Hari', 54500, -1, 1, 50, 0, 100030, 'manual', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'GPTSUB_100', 30, 'day', 'none', NULL, NULL),
    (2491692, 51999, 'MR-GPTSUB_500', '500M Token · 30 Hari', 263100, -1, 1, 50, 0, 500030, 'manual', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'GPTSUB_500', 30, 'day', 'none', NULL, NULL),
    (2491694, 52000, 'MR-GPTSUB_1000', '1B Token · 30 Hari', 499000, -1, 1, 50, 0, 1000030, 'manual', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'GPTSUB_1000', 30, 'day', 'none', NULL, NULL);

  -- Supplier mirror tables
  INSERT INTO storebat_products(id, name, price_usd, pricing_type, price_tiers_json, delivery_type, stock, last_seen_at, disappeared, api_test) VALUES
    (2, 'ElevenLabs Creator 12m FW', 49.99, 'fixed', '[]', 'stock', 8, datetime('now'), 0, 0),
    (4, 'Lovable Pro 12m FW', 49.99, 'fixed', '[]', 'stock', 3, datetime('now'), 0, 0),
    (7, 'Framer Pro 12m FW', 9.99, 'fixed', '[]', 'stock', 51, datetime('now'), 0, 0),
    (11, 'Mobbin 10x Seat 12m FW', 9.99, 'fixed', '[]', 'stock', 21, datetime('now'), 0, 0),
    (16, 'Warp build 1 year FW', 7.99, 'fixed', '[]', 'stock', 32, datetime('now'), 0, 0),
    (27, 'N8N Starter 12m FW', 18.99, 'fixed', '[]', 'stock', 10, datetime('now'), 0, 0),
    (30, 'Scribd 1M FW', 1.66, 'fixed', '[]', 'stock', 0, datetime('now'), 1, 0),
    (50, 'Duolingo Super 12m', 0.5, 'fixed', '[]', 'stock', 0, datetime('now'), 1, 0),
    (53, 'Autodesk Admin', 6.5, 'fixed', '[]', 'stock', 8, datetime('now'), 0, 0),
    (76, 'Airtable 12m', 3.99, 'fixed', '[]', 'stock', 21, datetime('now'), 0, 0),
    (77, 'Runway Pro 12m FW', 49.99, 'fixed', '[]', 'stock', 11, datetime('now'), 0, 0),
    (86, 'Manus Pro 1Y FW', 49.99, 'fixed', '[]', 'stock', 2, datetime('now'), 0, 0),
    (87, 'Railway Hobby 1Y FW', 8.99, 'fixed', '[]', 'stock', 12, datetime('now'), 0, 0),
    (117, 'Gemini Plus 6M No Card', 0.45, 'fixed', '[]', 'stock', 0, datetime('now'), 1, 0),
    (137, 'CDK Google AI Pro 12M', 1.1, 'fixed', '[]', 'stock', 0, datetime('now'), 1, 0),
    (138, 'OpenRouter $100', 59.99, 'fixed', '[]', 'stock', 2, datetime('now'), 0, 0),
    (143, 'ChatGPT Plus 1M 20D', 5.99, 'fixed', '[]', 'stock', 0, datetime('now'), 1, 0),
    (145, 'ChatGPT Business 1M FW', 10, 'fixed', '[]', 'stock', 14, datetime('now'), 0, 0),
    (151, 'Windows 11 Pro  Key', 2.1, 'fixed', '[]', 'stock', 4, datetime('now'), 0, 0),
    (162, 'pdf2go 1 years premuim', 0.35, 'fixed', '[]', 'stock', 100, datetime('now'), 0, 0);

  INSERT INTO tunvn_products(supplier_product_id, name, price_usdt, stock, axvara_product_id, fx_idr_per_usdt, visible) VALUES
    (103, '[KEY] HMA Android/PC 30D(W25D)', 0.15, 0, 130, 18459.27, 1),
    (121, 'Capcut Pro 7D(FW)', 0.22, 82, 123, 18459.27, 0),
    (123, 'Surfshark VPN 2M(FW)', 1.9, 20, 51981, 18459.27, 0);

  INSERT INTO aivault_products(service_id, name, stock, unit_price_usd, pricing_tiers_json, markup_percent, axvara_product_id, fx_idr_per_usd) VALUES
    ('service_proton_vpn_1y', 'Proton VPN Plus (1 Year)', 0, 3.5, '[]', 35, 51992, 18459.27),
    ('service_nord_vpn_1m', 'NordVPN (1 Month)', 0, 1.3, '[]', 35, 51993, 18459.27);

  INSERT INTO mirai_packages(package_code, group_key, name, quota_tokens, duration_seconds, reseller_price_vnd, cost_usdt, min_quantity, max_quantity, unlimited, remaining_today, markup_percent, axvara_product_id, is_active, synced_at) VALUES
    ('CLAUDE_10M', 'claude', 'Claude 10M tokens · 1D', 10000000, 86400, 7125, 0.274038, 1, 10000, 1, 0, 35, 454, 1, datetime('now')),
    ('FULL_10M', 'full', 'Full GPT + Claude 10M tokens · 1D', 10000000, 86400, 7600, 0.292308, 1, 10000, 1, 0, 35, 455, 1, datetime('now')),
    ('GPT_10M', 'gpt', 'GPT 10M tokens · 1D', 10000000, 86400, 6650, 0.255769, 1, 10000, 1, 0, 35, 456, 1, datetime('now')),
    ('TAU_50M', 'tau', 'Trung Quốc 50M tokens · 2D', 50000000, 172800, 19000, 0.730769, 1, 10000, 1, 0, 35, 457, 1, datetime('now')),
    ('CLAUDESUB_100', 'claudesub', 'Claude Subscription 20x $100 · 30D', 100000000, 2592000, 76000, 2.923077, 1, 50, 1, 0, 35, 51995, 1, datetime('now')),
    ('CLAUDESUB_500', 'claudesub', 'Claude Subscription 20x $500 · 30D', 500000000, 2592000, 361000, 13.884615, 1, 50, 1, 0, 35, 51996, 1, datetime('now')),
    ('CLAUDESUB_1000', 'claudesub', 'Claude Subscription 20x $1000 · 30D', 1000000000, 2592000, 665000, 25.576923, 1, 50, 1, 0, 35, 51997, 1, datetime('now')),
    ('GPTSUB_100', 'gptsub', 'Codex Subscription 20x $100 · 30D', 100000000, 2592000, 57000, 2.192308, 1, 50, 1, 0, 35, 51998, 1, datetime('now')),
    ('GPTSUB_500', 'gptsub', 'Codex Subscription 20x $500 · 30D', 500000000, 2592000, 275500, 10.596154, 1, 50, 1, 0, 35, 51999, 1, datetime('now')),
    ('GPTSUB_1000', 'gptsub', 'Codex Subscription 20x $1000 · 30D', 1000000000, 2592000, 522500, 20.096154, 1, 50, 1, 0, 35, 52000, 1, datetime('now'));

  INSERT INTO sk_products(sk_variant_id, sk_product_id, sk_product_name, sk_variant_name, sk_price, sk_stock, sk_order_process, sk_status, axvara_product_id, axvara_variant_id, is_active) VALUES
    ('66', '28', 'HideMyAss VPN', '1 Bulan Sharing', 3350, 4, 'auto', 'on', 82, 145, 1),
    ('21', '2', 'Zoom Meetings Pro', 'Akun Sendiri 2 Minggu', 10000, 0, 'auto', 'off', 62, 146, 1),
    ('5398', '10', 'Capcut', '28 Hari', 5000, 0, 'auto', 'off', 76, 184, 1);

  -- Existing product groups
  INSERT INTO product_groups(id, name, mode, prefer_product_id, prefer_margin, winner_product_id) VALUES
    (5, 'CapCut Pro', 'merge_variants', 76, 0, 76),
    (10, 'HMA VPN', 'merge_variants', 130, 0, 130),
    (20, 'Surfshark VPN', 'merge_variants', 36, 0, 36),
    (35, 'NordVPN', 'merge_variants', 107, 0, 107),
    (40, 'ElevenLabs', 'merge_variants', 126, 0, 126),
    (44, 'Proton VPN Plus', 'merge_variants', 382, 0, 382);

  INSERT INTO product_group_members(group_id, product_id, position) VALUES
    (5, 76, 0), (5, 123, 1),
    (10, 19, 0), (10, 82, 1), (10, 130, 2),
    (20, 36, 0),
    (35, 107, 0),
    (40, 126, 0), (40, 400, 1),
    (44, 382, 0);

  INSERT INTO product_group_slots(id, group_id, name, winner_variant_id, sort_order) VALUES
    (8, 10, 'Key 30 Hari', 7644, 0);
  INSERT INTO product_group_slot_members(slot_id, variant_id, position) VALUES
    (8, 40, 0), (8, 5642, 1), (8, 7644, 2);
`;

describe("Catalog expansion & cleanup 2026-12-05 (mappers + copy + migration 0183)", () => {
  it("maps new StoreBat, TUNVN, AIVault, and Mirai families with valid ID+EN copy", () => {
    expect(storebatFamily(151, "feed")).toMatchObject({ key: "windows", slug: "windows-11-pro-sb", category: 6, label: "Key 1 PC (Lifetime)" });
    expect(storebatFamily(162, "feed")).toMatchObject({ key: "pdf2go", slug: "pdf2go-sb", category: 3, label: "Premium 12 Bulan", imageUrl: "/brand/catalog/products/pdf2go.jpg" });
    expect(STOREBAT_COPY.warp.description).toContain("48 jam");
    expect(STOREBAT_COPY.warp.variants["SB-16"].admin_terms).toContain("48 jam");
    expect(STOREBAT_COPY.warp.variants["SB-16"].admin_terms_en).toContain("48 hours");

    expect(tunvnFamilyForSupplierId(121)?.member.label).toBe("Pro 7 Hari (Full Garansi)");
    expect(tunvnFamilyForSupplierId(123)?.family).toMatchObject({ key: "surfshark", slug: "surfshark-vpn-tunvn" });

    expect(aivaultFamily("service_proton_vpn_1y", "feed")).toMatchObject({ key: "proton-vpn-1y", slug: "proton-vpn-1y-av", label: "Plus 12 Bulan" });
    expect(aivaultFamily("service_nord_vpn_1m", "feed")).toMatchObject({ key: "nord-vpn", slug: "nord-vpn-av", label: "1 Bulan Private" });

    expect(miraiFamily({ package_code: "CLAUDESUB_100", group: "claudesub", name: "Claude Sub", quota_tokens: 100_000_000, duration_seconds: 2_592_000 }))
      .toMatchObject({ key: "claudesub", name: "Claude Subscription 20x", slug: "claude-subscription-20x-mr", category: 1 });
    expect(miraiFamily({ package_code: "GPTSUB_100", group: "gptsub", name: "Codex Sub", quota_tokens: 100_000_000, duration_seconds: 2_592_000 }))
      .toMatchObject({ key: "gptsub", name: "Codex Subscription 20x", slug: "codex-subscription-20x-mr", category: 1 });
    expect(miraiCategoryForName("other", "Codex Special Plan")).toBe(1);
    expect(MIRAI_COPY.claudesub.variants["MR-CLAUDESUB_1000"].admin_terms).toContain("1 miliar (1B)");
    expect(MIRAI_COPY.gptsub.variants["MR-GPTSUB_500"].admin_terms_en).toContain("500 million (500M)");
  });

  it("0183 activates approved P1/P2 items, consolidates Mirai subs, cleans dead SK/SB variants, preserves holds, and reruns with 0 writes", async () => {
    const sql = fx.sql;
    sql.exec(PRODUCTION_LIKE_SEED);
    sql.exec(MIGRATION_0183);

    // 1. P1A HMA VPN: #82 & #19 active, WR manual #40 stays OFF, Slot #8 switched to Jaspay #5642
    expect(sql.prepare("SELECT is_active FROM products WHERE id IN (19, 82) ORDER BY id").all()).toEqual([{ is_active: 1 }, { is_active: 1 }]);
    expect(sql.prepare("SELECT is_active FROM product_variants WHERE id = 40").get()).toEqual({ is_active: 0 });
    expect(sql.prepare("SELECT winner_variant_id FROM product_group_slots WHERE id = 8").get()).toEqual({ winner_variant_id: 5642 });

    // 2. P1B Surfshark TUNVN-123: rekeyed, active, visible=1, added to Group #20
    expect(sql.prepare("SELECT tunvn_family, slug, name, is_active, image_url FROM products WHERE id = 51981").get()).toEqual({
      tunvn_family: "surfshark",
      slug: "surfshark-vpn-tunvn",
      name: "Surfshark VPN",
      is_active: 1,
      image_url: "/r2/products/62292fdfb8dc12fbb0c938763146dfc6.webp",
    });
    expect(sql.prepare("SELECT label, is_active, duration_value, duration_unit, warranty_type, warranty_value FROM product_variants WHERE sku='TUNVN-123'").get()).toEqual({
      label: "2 Bulan Private (Full Garansi)",
      is_active: 1,
      duration_value: 2,
      duration_unit: "month",
      warranty_type: "full",
      warranty_value: 60,
    });
    expect(sql.prepare("SELECT visible FROM tunvn_products WHERE supplier_product_id=123").get()).toEqual({ visible: 1 });
    expect(sql.prepare("SELECT group_id FROM product_group_members WHERE product_id=51981").get()).toEqual({ group_id: 20 });

    // 3. P1C Windows 11 Pro SB-151: rekeyed, moved to cat 6, active, grouped with #23
    expect(sql.prepare("SELECT storebat_family, slug, name, category_id, is_active FROM products WHERE id = 51979").get()).toEqual({
      storebat_family: "windows",
      slug: "windows-11-pro-sb",
      name: "Windows 11 Pro",
      category_id: 6,
      is_active: 1,
    });
    expect(sql.prepare("SELECT label, is_active, duration_unit FROM product_variants WHERE sku='SB-151'").get()).toEqual({
      label: "Key 1 PC (Lifetime)",
      is_active: 1,
      duration_unit: "lifetime",
    });
    const winGroup = sql.prepare("SELECT id, mode, prefer_product_id FROM product_groups WHERE lower(name)='windows 10 / 11 pro'").get() as { id: number; mode: string; prefer_product_id: number };
    expect(winGroup).toMatchObject({ mode: "merge_variants", prefer_product_id: 23 });
    expect(sql.prepare("SELECT product_id FROM product_group_members WHERE group_id=? ORDER BY position").all(winGroup.id)).toEqual([{ product_id: 23 }, { product_id: 51979 }]);

    // 4. P1D CapCut TUNVN-121: fixed label 7 Hari, active, visible=1
    expect(sql.prepare("SELECT label, is_active, duration_value, duration_unit, warranty_type FROM product_variants WHERE sku='TUNVN-121'").get()).toEqual({
      label: "Pro 7 Hari (Full Garansi)",
      is_active: 1,
      duration_value: 7,
      duration_unit: "day",
      warranty_type: "full",
    });
    expect(sql.prepare("SELECT visible FROM tunvn_products WHERE supplier_product_id=121").get()).toEqual({ visible: 1 });

    // 5. P2A PDF2Go SB-162: rekeyed, local icon, active
    expect(sql.prepare("SELECT storebat_family, slug, name, category_id, image_url, is_active FROM products WHERE id = 52003").get()).toEqual({
      storebat_family: "pdf2go",
      slug: "pdf2go-sb",
      name: "PDF2Go Premium",
      category_id: 3,
      image_url: "/brand/catalog/products/pdf2go.jpg",
      is_active: 1,
    });
    expect(sql.prepare("SELECT label, is_active, duration_value, duration_unit FROM product_variants WHERE sku='SB-162'").get()).toEqual({
      label: "Premium 12 Bulan",
      is_active: 1,
      duration_value: 12,
      duration_unit: "month",
    });

    // 6. P2B MiraiAPI: 4 existing token products active + 2 consolidated Subscription 20x products active + 4 fallbacks archived
    expect(sql.prepare("SELECT COUNT(*) AS n FROM products WHERE id IN (454,455,456,457) AND is_active=1").get()).toEqual({ n: 4 });
    expect(sql.prepare("SELECT mirai_family, slug, name, category_id, is_active FROM products WHERE id=51995").get()).toEqual({
      mirai_family: "claudesub",
      slug: "claude-subscription-20x-mr",
      name: "Claude Subscription 20x",
      category_id: 1,
      is_active: 1,
    });
    expect(sql.prepare("SELECT mirai_family, slug, name, category_id, is_active FROM products WHERE id=51998").get()).toEqual({
      mirai_family: "gptsub",
      slug: "codex-subscription-20x-mr",
      name: "Codex Subscription 20x",
      category_id: 1,
      is_active: 1,
    });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM product_variants WHERE product_id=51995 AND is_active=1").get()).toEqual({ n: 3 });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM product_variants WHERE product_id=51998 AND is_active=1").get()).toEqual({ n: 3 });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM products WHERE id IN (51996,51997,51999,52000) AND archived_at IS NOT NULL AND is_active=0").get()).toEqual({ n: 4 });

    // 7. P2C 12 StoreBat tools active, Warp tightened to 48 jam, SB-73 stays OFF
    expect(sql.prepare("SELECT COUNT(*) AS n FROM products WHERE id IN (385,389,400,405,418,420,424,426,429,436,440,450) AND is_active=1").get()).toEqual({ n: 12 });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM product_variants WHERE sku IN ('SB-2','SB-4','SB-7','SB-11','SB-16','SB-27','SB-53','SB-76','SB-77','SB-86','SB-87','SB-138') AND is_active=1").get()).toEqual({ n: 12 });
    expect(sql.prepare("SELECT is_active FROM product_variants WHERE sku='SB-73'").get()).toEqual({ is_active: 0 });
    expect(sql.prepare("SELECT description, description_en FROM products WHERE id=450").get()).toMatchObject({
      description: expect.stringContaining("48 jam"),
      description_en: expect.stringContaining("48 hours"),
    });
    expect(sql.prepare("SELECT admin_terms, admin_terms_en FROM product_variants WHERE sku='SB-16'").get()).toMatchObject({
      admin_terms: expect.stringContaining("48 jam"),
      admin_terms_en: expect.stringContaining("48 hours"),
    });

    // 8. Holds preserved: ChatGPT Business SB-145 & WR Office #22 untouched
    expect(sql.prepare("SELECT is_active FROM product_variants WHERE sku='SB-145'").get()).toEqual({ is_active: 0 });
    expect(sql.prepare("SELECT is_active FROM products WHERE id=22").get()).toEqual({ is_active: 0 });

    // 9. Housekeeping: 5 disappeared SB deactivated, 2 AIVault VPN mapped & grouped, 2 fixture SK off variants deactivated
    expect(sql.prepare("SELECT COUNT(*) AS n FROM product_variants WHERE sku IN ('SB-137','SB-117','SB-30','SB-50','SB-143') AND is_active=0").get()).toEqual({ n: 5 });
    expect(sql.prepare("SELECT is_active FROM products WHERE id=407").get()).toEqual({ is_active: 1 }); // stable card preserved
    expect(sql.prepare("SELECT aivault_family, slug, is_active FROM products WHERE id=51992").get()).toEqual({ aivault_family: "proton-vpn-1y", slug: "proton-vpn-1y-av", is_active: 1 });
    expect(sql.prepare("SELECT aivault_family, slug, is_active FROM products WHERE id=51993").get()).toEqual({ aivault_family: "nord-vpn", slug: "nord-vpn-av", is_active: 1 });
    expect(sql.prepare("SELECT group_id FROM product_group_members WHERE product_id=51992").get()).toEqual({ group_id: 44 });
    expect(sql.prepare("SELECT group_id FROM product_group_members WHERE product_id=51993").get()).toEqual({ group_id: 35 });
    expect(sql.prepare("SELECT COUNT(*) AS n FROM product_variants WHERE sku IN ('SK-21','SK-5398') AND is_active=0").get()).toEqual({ n: 2 });

    // 10. All newly written curated copy parses cleanly in both ID & EN and never leaks supplier names
    const copyRows = sql.prepare(
      `SELECT sku, admin_terms, admin_terms_en, admin_activation, admin_activation_en
       FROM product_variants
       WHERE sku IN ('TUNVN-123','TUNVN-121','SB-151','SB-162','AV-service_proton_vpn_1y','AV-service_nord_vpn_1m',
                     'MR-CLAUDESUB_100','MR-CLAUDESUB_500','MR-CLAUDESUB_1000','MR-GPTSUB_100','MR-GPTSUB_500','MR-GPTSUB_1000')`
    ).all() as Array<{ sku: string; admin_terms: string; admin_terms_en: string; admin_activation: string; admin_activation_en: string }>;
    expect(copyRows.length).toBe(12);
    for (const r of copyRows) {
      expect(parseAdminVariantCopy(r.admin_terms, r.admin_activation), `${r.sku} ID`).not.toBeNull();
      expect(parseAdminVariantCopy(r.admin_terms_en, r.admin_activation_en), `${r.sku} EN`).not.toBeNull();
      const joined = `${r.admin_terms}\n${r.admin_terms_en}\n${r.admin_activation}\n${r.admin_activation_en}`;
      expect(joined, `${r.sku} leak`).not.toMatch(/\b(?:storebat|ventebot|tunvn|aivault|warung\s*rebahan|sekalipay)\b/i);
    }

    // 11. Foreign keys + revision + strict 0-write idempotency
    expect(sql.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(sql.prepare("SELECT value FROM store_settings WHERE key='catalog_revision_market'").get())
      .toEqual({ value: "0183-catalog-expansion-20261205" });

    const changesBeforeRerun = sql.prepare("SELECT total_changes() AS n").get();
    sql.exec(MIGRATION_0183);
    expect(sql.prepare("SELECT total_changes() AS n").get()).toEqual(changesBeforeRerun);

    // 12. End-to-end check with supplier projections, decideAllGroups, and public storefront queries
    const db = createDatabaseAccess(fx.db);
    expect(await projectMiraiCatalog(db, 18459.27)).toMatchObject({ ok: true });
    expect(await projectAivaultCatalog(db, 18459.27)).toMatchObject({ ok: true });
    const sbLease = JSON.stringify({ owner: "t", until: Date.now() + 60_000 });
    sql.prepare("INSERT OR REPLACE INTO store_settings(key,value) VALUES('storebat_catalog_lease',?)").run(sbLease);
    expect(await projectStorebatCatalog(db, 18459.27, sbLease)).toMatchObject({ ok: true });
    await decideAllGroups(db);

    const active = await listActiveProducts();
    const slugs = active.map((p) => p.slug);
    expect(slugs).toContain("pdf2go-sb");
    expect(slugs).toContain("framer-sb");
    expect(slugs).toContain("warp-sb");
    expect(slugs).toContain("railway-sb");
    expect(slugs).toContain("n8n-sb");
    expect(slugs).toContain("claude-subscription-20x-mr");
    expect(slugs).toContain("codex-subscription-20x-mr");
    expect(slugs).toContain("api-claude-token-mr");
    expect(slugs).toContain("windows-10-11-pro");
    expect(slugs).not.toContain("windows-11-pro-sb"); // merged into #23 card
    expect(slugs).not.toContain("surfshark-vpn-tunvn"); // merged into #36 card

    // Windows merged PDP exposes both WR and SB-151
    const winDetail = await getProductDetail("windows-10-11-pro");
    expect(winDetail?.variants?.some((v) => v.sku === "SB-151" && v.stock === 4)).toBe(true);

    // HMA merged PDP now has stock via SK-66 & Jaspay 30 Hari
    const hmaDetail = await getProductDetail("hma-vpn-tunvn");
    expect(hmaDetail?.variants?.some((v) => v.id === 5642 && v.stock === -1)).toBe(true);
    expect(hmaDetail?.variants?.some((v) => v.id === 145 && v.stock === 4)).toBe(true);
    expect(hmaDetail?.variants?.some((v) => v.id === 40)).toBe(false); // manual WR stays hidden

    // ElevenLabs merged PDP now exposes SB-2 Creator 12 Bulan
    const elDetail = await getProductDetail("elevenlabs-tunvn");
    expect(elDetail?.variants?.some((v) => v.sku === "SB-2" && v.stock === 8)).toBe(true);

    // Mirai consolidated subscriptions remain stock=-1 after projectMiraiCatalog
    const claudeSubDetail = await getProductDetail("claude-subscription-20x-mr");
    expect(claudeSubDetail?.variants?.length).toBe(3);
    expect(claudeSubDetail?.variants?.every((v) => v.stock === -1)).toBe(true);
  });

  it("0183 safely no-ops on empty database", () => {
    const sql = fx.sql;
    expect(() => sql.exec(MIGRATION_0183)).not.toThrow();
    expect(sql.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("applies and replays cleanly on workerd D1 (Miniflare)", async () => {
    const runtime = new Miniflare({
      modules: true,
      compatibilityDate: "2026-08-06",
      d1Databases: ["DB"],
      script: 'export default { fetch() { return new Response("ok"); } };',
    });
    try {
      const db = await runtime.getD1Database("DB");
      const schema = fx.sql.prepare(`SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND (
        (type='table' AND name IN ('categories','products','product_variants','crypto_market_snapshot',
          'storebat_products','tunvn_products','aivault_products','mirai_packages','sk_products',
          'product_groups','product_group_members','product_group_slots','product_group_slot_members','product_group_dirty','store_settings'))
        OR name IN ('idx_pg_slot_members_slot','idx_product_group_slots_group_name','idx_products_storebat_family','pg_dirty_member_insert')
      ) ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END`).all();
      await db.batch(schema.map((row) => db.prepare(String(row.sql))));
      const prepareStatements = (sql: string) =>
        sql.replace(/^--.*$/gm, "").split(/;\s*(?:\n|$)/).map((s) => s.trim()).filter(Boolean).map((s) => db.prepare(s));
      await db.batch(prepareStatements(PRODUCTION_LIKE_SEED));
      await db.batch(prepareStatements(MIGRATION_0183));

      const rev = await db.prepare("SELECT value FROM store_settings WHERE key='catalog_revision_market'").first<{ value: string }>();
      expect(rev?.value).toBe("0183-catalog-expansion-20261205");
      const activeMirai = await db.prepare("SELECT COUNT(*) AS n FROM products WHERE mirai_family IS NOT NULL AND is_active=1 AND archived_at IS NULL").first<{ n: number }>();
      expect(activeMirai?.n).toBe(6);

      // Strict per-statement 0-write idempotency on real workerd D1
      const replay: { meta: { changes: number } }[] = await db.batch(prepareStatements(MIGRATION_0183));
      expect(replay.every(({ meta }) => meta.changes === 0)).toBe(true);
    } finally {
      await runtime.dispose();
    }
  }, 30000);
});
