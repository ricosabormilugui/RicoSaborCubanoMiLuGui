import { Router } from "express";
import { createOrder, listMyOrders } from "../controllers/orders.controller.js";
import { getShippingQuote } from "../controllers/shipping.controller.js";
import { optionalAuth, requireAuth } from "../middleware/auth.middleware.js";

import { createRateLimit } from "../middleware/rate-limit.middleware.js";
import { getCouponCapabilities, validateCoupon } from "../controllers/coupons.controller.js";

const router = Router();

router.get("/coupons/capabilities", getCouponCapabilities);
router.post("/coupons/validate", createRateLimit({ windowMs: 60_000, max: 30 }), optionalAuth, validateCoupon);
router.post("/orders", optionalAuth, createOrder);
router.post("/shipping/quote", getShippingQuote);
router.get("/orders/me", requireAuth, listMyOrders);

export default router;
