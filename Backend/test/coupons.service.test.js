import assert from "node:assert/strict";
import test from "node:test";
import { calculateCanonicalOrderItems } from "../src/services/order-pricing.service.js";
import { calculateCouponDiscount, normalizeCouponDefinition } from "../src/services/coupons.service.js";
import { planPrimer10 } from "../src/migrations/f011-primer10.js";

const definition = (options = {}) => normalizeCouponDefinition({
  code: " a horra ", enabled: true, type: "percent", value: 1250, ...options
});
const item = { baseProductId: "tarta", category: "tartas", unitPrice: 10.01, quantity: 1 };

test("normaliza el código y valida formato, límites y vigencia", () => {
  assert.equal(definition().code, "AHORRA");
  for (const invalid of [{ code: "a*" }, { maxUses: 0 }, { maxUsesPerCustomer: 1.5 }, { value: 10001 }, { startsAt: "2026-01-01" }]) {
    assert.throws(() => definition(invalid));
  }
  const timed = definition({ startsAt: "2026-01-01T01:00:00+01:00", endsAt: "2026-01-02T00:00:00Z" });
  assert.throws(() => calculateCouponDiscount(timed, [item], new Date("2025-12-31T23:59:59Z")));
  assert.equal(calculateCouponDiscount(timed, [item], new Date(timed.startsAt)).discountCents, 125);
  assert.throws(() => calculateCouponDiscount(timed, [item], new Date(timed.endsAt)));
  assert.throws(() => calculateCouponDiscount(definition({ enabled: false }), [item]));
});

test("intersecta productos y categorías, excluye ofertas y limita un descuento fijo", () => {
  const coupon = definition({ type: "fixed", value: 4000, productIds: ["tarta"], categories: ["tartas"], allowSaleItems: false });
  const result = calculateCouponDiscount(coupon, [
    item, { ...item, category: "extras" }, { ...item, baseProductId: "otro" }, { ...item, onSale: true }
  ]);
  assert.equal(result.eligibleCents, 1001);
  assert.equal(result.discountCents, 1001);
  assert.throws(() => calculateCouponDiscount({ ...coupon, minimumSubtotalCents: 1002 }, [item]));
  assert.equal(calculateCouponDiscount(definition({ value: 5000 }), [{ ...item, unitPrice: 0.01 }]).discountCents, 1);
});

test("cotiza variantes y extras desde catálogo por cantidad, sin incorporar envío ni precios del cliente", async () => {
  const items = await calculateCanonicalOrderItems([{
    productId: "tarta", quantity: 2, unitPrice: 0.01, shippingCost: 19, customization: [{ groupKey: "sizes", optionId: "grande", priceModifier: 1 }]
  }], { productFinder: async () => ({
    name: "Tarta", price: 10, category: "tartas", customizationOptions: { sizes: [{ id: "grande", name: "Grande", priceModifier: 5 }] }
  }) });
  assert.equal(calculateCouponDiscount(definition({ value: 1000 }), items).discountCents, 300);
});

test("dry-run conserva histórico, reservas y pagos de pedidos cancelados, y detecta discrepancias", () => {
  const base = { couponCode: "PRIMER10", discountAmount: 2, subtotal: 20 };
  const orders = [
    { ...base, orderId: "paid", paymentStatus: "cancelled", paymentConfirmedAt: "2026-01-01", status: "cancelado", customerId: "a" },
    { ...base, orderId: "reserved", customerId: "b" },
    { ...base, orderId: "released", customer: { phone: "600 000 003" }, inventoryReleasedAt: "2026-01-01", status: "cancelado" }
  ];
  const customers = [{ _id: "b", email: "guest@example.test", firstOrderCoupon: { orderId: "reserved", status: "used" } }];
  const first = planPrimer10({ orders, customers });
  assert.deepEqual(first.issues, []);
  assert.deepEqual(first.redemptions.map((row) => row.state), ["consumed", "reserved", "released"]);
  assert.ok(first.redemptions[1].aliases.includes("email:guest@example.test"));
  assert.deepEqual(planPrimer10({ orders, customers, redemptions: first.redemptions }), first);
  const conflict = planPrimer10({ orders, customers: [...customers, { _id: "other", firstOrderCoupon: { orderId: "absent", status: "used" } }],
    catalog: [{ _id: "AHORRA" }, { _id: "ahorra" }] });
  assert.deepEqual(conflict.issues, ["catalog-code-conflict", "unreconciled-customer-marker"]);
});
