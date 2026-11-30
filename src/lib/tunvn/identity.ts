/** The reserved, unique SKU survives a product rename. Older fixed-size bundles are different SKUs. */
export function isTunvnBuffVariant(row: Record<string, unknown>): boolean {
  return row.sku === "TUNVN-BUFF-1B" && row.tunvn_source_product_id == null
    && Number(row.tunvn_buff_quantity_b) === 1 && row.buyer_field_key === "muse_invite_code" && Number(row.max_qty) === 30;
}

/** Reserved current SKUs or a durable account mapping must never silently become a manual sale. */
export function expectsTunvnDelivery(row: Record<string, unknown>): boolean {
  return row.tunvn_source_product_id != null || /^(?:TUNVN-\d+|TUNVN-BUFF-1B)$/.test(String(row.sku ?? ""));
}
