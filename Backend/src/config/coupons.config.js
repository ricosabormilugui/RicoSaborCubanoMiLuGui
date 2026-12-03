export const LEGACY_COUPON_CODE = "PRIMER10";

function isTrue(value) {
  return String(value ?? "").trim().toLowerCase() === "true";
}

export const couponEngineEnabled = () => isTrue(process.env.COUPON_ENGINE_ENABLED);
export const couponAdmissionEnabled = () => couponEngineEnabled() &&
  (process.env.COUPON_ACCEPT_NEW == null || isTrue(process.env.COUPON_ACCEPT_NEW));

export function couponCapabilities() {
  return { engineEnabled: couponEngineEnabled(), acceptsNew: couponAdmissionEnabled() };
}

export function hasLegacyCoupon(order) {
  const discount = order?.promotions?.firstOrderDiscount;
  return String(order?.couponCode ?? "").trim().toUpperCase() === LEGACY_COUPON_CODE ||
    (discount?.code === LEGACY_COUPON_CODE && discount.status === "used");
}
