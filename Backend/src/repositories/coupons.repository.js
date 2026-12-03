import { getCollection } from "../lib/mongo.js";

export const couponCatalog = () => getCollection("coupons");
export const couponRedemptions = () => getCollection("coupon_redemptions");

export async function lockCouponLifecycle(session) {
  if (!session) throw new Error("Coupon lifecycle requires a transaction");
  const collection = await getCollection("coupon_lifecycle");
  const result = await collection.updateOne({ _id: "checkout" }, { $inc: { version: 1 } }, { session });
  if (!result.matchedCount) throw new Error("Coupon lifecycle has not been initialized");
}

export async function changeRedemption(orderId, state, session) {
  if (!session) throw new Error("Coupon redemption requires a transaction");
  const collection = await couponRedemptions();
  return collection.updateOne({ _id: orderId, state: "reserved" }, {
    $set: { state, updatedAt: new Date().toISOString() }
  }, { session });
}
