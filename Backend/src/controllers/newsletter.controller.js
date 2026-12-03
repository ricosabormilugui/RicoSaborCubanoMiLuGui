import { subscribeCustomerToNewsletter } from "../repositories/customers.repository.js";

import { couponCapabilities } from "../config/coupons.config.js";

export function newsletterOffer(_req, res) {
  res.set("Cache-Control", "no-store").json({ ...couponCapabilities(), legacyCoupon: false });
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email ?? "").trim());
}

export async function subscribeNewsletter(req, res) {
  try {
    const { email, consent } = req.body ?? {};

    if (!isValidEmail(email)) {
      return res.status(400).json({ ok: false, error: "Email inválido" });
    }

    if (consent !== true) {
      return res.status(400).json({ ok: false, error: "Consentimiento legal requerido" });
    }

    const result = await subscribeCustomerToNewsletter({
      email,
      consent: true,
      source: "footer_newsletter"
    });

    return res.status(200).json({
      ok: true,
      duplicated: Boolean(result?.duplicated)
    });
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(200).json({ ok: true, duplicated: true });
    }

    return res.status(500).json({ ok: false, error: error.message ?? "Unexpected error" });
  }
}
