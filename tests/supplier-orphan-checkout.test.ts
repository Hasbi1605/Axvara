import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createOrderWithStock } from '@/lib/db/orders-create';
import { createChannelOrderAtomic } from '@/lib/commerce';
import { createD1Fixture } from './helpers/d1-fixture';

let fx: ReturnType<typeof createD1Fixture>;
beforeEach(() => { fx = createD1Fixture(); vi.stubEnv('BUYER_ORDER_ACCESS_SECRET','fixture-only'); });
afterEach(() => { fx.close(); vi.unstubAllEnvs(); });

it.each(['web','telegram'].flatMap(channel => ['aivault','pixel'].map(supplier => ({channel,supplier}))))(
  '$channel does not turn a $supplier SKU with a missing source mapping into a manual order', async ({channel,supplier}) => {
    const pixel = supplier === 'pixel';
    fx.sql.prepare(`INSERT INTO products(id,name,slug,price,stock,is_active,telegram_enabled,aivault_family,pixelverif_family)
      VALUES(1,'Fixture','renamed',5000,2,1,1,?,?)`).run(pixel ? null : 'gemini',pixel ? 'google_ai_pro_3m' : null);
    fx.sql.prepare(`INSERT INTO product_variants(id,product_id,label,sku,price,stock,is_active) VALUES(1,1,'Test',?,5000,2,1)`)
      .run(pixel ? 'PV-NORMAL-3' : 'AV-service_gemini_plus_6m');
    const common = {customerName:'Fixture',items:[{product_id:1,variant_id:1,name:'Fixture',price:5000,qty:1}],subtotal:5000,paymentMethod:'qris',paymentAccount:'-'};
    const order = channel === 'web' ? createOrderWithStock({...common,code:'ORPHAN-WEB',quoteId:'fixture',customerWa:'628000000000',customerEmail:null,proofUrl:null})
      : createChannelOrderAtomic({...common,orderCode:'ORPHAN-TG',salesChannel:'telegram',telegramUserId:'123',telegramChatId:'123',lines:[{productId:1,variantId:1,qty:1,fulfillmentMode:'manual',stock:2}],variantSnapshot:'{}',primaryVariantId:1,fulfillmentStatus:'manual_required'});
    await expect(order).rejects.toThrow();
    expect(fx.sql.prepare('SELECT COUNT(*) n FROM orders').get()).toEqual({n:0});
    expect(fx.sql.prepare('SELECT stock FROM product_variants WHERE id=1').get()).toEqual({stock:2});
  },
);
