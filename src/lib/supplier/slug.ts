/** Reserve space for the distinguishing suffix instead of truncating it off. */
export function supplierSlug(base: string, suffix: string): string {
  return base.slice(0, 80 - suffix.length).replace(/-+$/, "") + suffix;
}
