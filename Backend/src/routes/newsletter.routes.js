import { Router } from "express";
import { newsletterOffer, subscribeNewsletter } from "../controllers/newsletter.controller.js";
import { createRateLimit, identityRateKey } from "../middleware/rate-limit.middleware.js";

const router = Router();

router.get("/newsletter/offer", newsletterOffer);
router.post("/newsletter", createRateLimit({ windowMs: 15 * 60_000, max: 10, keyGenerator: identityRateKey }), subscribeNewsletter);

export default router;
