import { customerAssignmentOptions, customerCouponIdentity, customerCouponSummaries, existingCustomerAssignment, manualAssignmentIssue } from "../services/customer-coupons.service.js";
import { couponCapabilities, LEGACY_COUPON_CODE } from "../config/coupons.config.js";
import { couponCatalog, couponRedemptions, lockCouponLifecycle } from "../repositories/coupons.repository.js";
import { calculateCanonicalOrderItems, OrderPricingError } from "../services/order-pricing.service.js";
import { getCollection, runMongoTransaction } from "../lib/mongo.js";
import { ObjectId } from "mongodb";
import { assignCoupon, couponAssignments, CouponError, couponEngineEnabled, normalizeCoupon, normalizeCouponDefinition, quoteManagedCoupon, resolveCouponIdentity } from "../services/coupons.service.js";

function handle(operation) {
  return async (req, res, next) => {
    try {
      await operation(req, res);
    } catch (error) {
      if (error instanceof CouponError || error instanceof OrderPricingError) {
        return res.status(error.status ?? 400).json({ message: error.message, code: error.code });
      }
      if (error.code === 11000) return res.status(409).json({ message: "El código ya existe." });
      return next(error);
    }
  };
}

function validityFilter(value, now) {
  const started = { $or: [{ startsAt: null }, { startsAt: { $lte: now } }] };
  const open = { $or: [{ endsAt: null }, { endsAt: { $gt: now } }] };
  if (value === "current") return { $and: [started, open] };
  if (value === "scheduled") return { startsAt: { $gt: now } };
  if (value === "expired") return { endsAt: { $ne: null, $lte: now } };
  return {};
}

export const listCoupons = handle(async (req, res) => {
  const catalog = await couponCatalog();
  const after = normalizeCoupon(req.query.after);
  const search = normalizeCoupon(req.query.search);
  const { status, type, validity } = req.query;
  if (search && !/^[A-Z0-9_-]{1,48}$/.test(search)) throw new CouponError("Código de búsqueda inválido.");
  const now = new Date().toISOString();
  const filter = {
    ...(after || search || status === "enabled" || status === "disabled" ? { _id: {
      ...(after ? { $gt: after } : {}), ...(search ? { $regex: search } : {}),
      ...(["enabled", "disabled"].includes(status) ? { $ne: LEGACY_COUPON_CODE } : {})
    } } : {}),
    ...(["percent", "fixed"].includes(type) ? { type } : {}),
    ...(status === "archived" ? { archivedAt: { $ne: null } } : {}),
    ...(status === "enabled" || status === "disabled" ? { archivedAt: null, enabled: status === "enabled" } : {}),
    ...validityFilter(validity, now)
  };
  const limit = req.query.limit === "30" ? 30 : 100;
  const rows = await catalog.find(filter).sort({ _id: 1 }).limit(limit + 1).toArray();
  const items = rows.slice(0, limit);
  if (items.some(coupon => coupon._id === LEGACY_COUPON_CODE)) {
    const historical = items.find(coupon => coupon._id === LEGACY_COUPON_CODE);
    historical.readOnly = true;
    historical.enabled = false;
  }
  res.set("Cache-Control", "no-store").json({ items, nextCursor: rows.length > limit ? items.at(-1)._id : null, ...couponCapabilities() });
});

async function summarizeRedemptions(filter) {
  const collection = await couponRedemptions();
  const groups = await collection.aggregate([
    { $match: filter },
    { $group: { _id: "$state", count: { $sum: 1 }, discountCents: { $sum: "$snapshot.discountCents" } } }
  ]).toArray();
  const counts = Object.fromEntries(groups.map((group) => [group._id, group.count]));
  return {
    reserved: counts.reserved ?? 0,
    consumed: counts.consumed ?? 0,
    released: counts.released ?? 0,
    discountCents: groups.find((group) => group._id === "consumed")?.discountCents ?? 0
  };
}

export const couponSummary = handle(async (_req, res) => {
  const catalog = await couponCatalog();
  const [enabledInWindow, usage] = await Promise.all([
    catalog.countDocuments({ _id: { $ne: LEGACY_COUPON_CODE }, enabled: true, archivedAt: null, ...validityFilter("current", new Date().toISOString()) }),
    summarizeRedemptions({ code: { $ne: LEGACY_COUPON_CODE } })
  ]);
  res.set("Cache-Control", "no-store").json({ enabledInWindow, ...usage, ...couponCapabilities() });
});

export const couponHistory = handle(async (req, res) => {
  const code = normalizeCoupon(req.params.code);
  const catalog = await couponCatalog();
  if (!await catalog.findOne({ _id: code }, { projection: { _id: 1 } })) return res.sendStatus(404);
  const collection = await couponRedemptions();
  const after = typeof req.query.after === "string" ? req.query.after : "";
  const filter = { code, ...(after ? { _id: { $gt: after } } : {}) };
  const [rows, usage] = await Promise.all([
    collection.find(filter, {
      projection: { _id: 1, state: 1, createdAt: 1, updatedAt: 1, snapshot: 1 }
    }).sort({ _id: 1 }).limit(31).toArray(),
    summarizeRedemptions({ code })
  ]);
  const items = rows.slice(0, 30);
  res.json({ items, nextCursor: rows.length > 30 ? items.at(-1)._id : null, usage });
});

function guardPrimer10(code) {
  if (code === LEGACY_COUPON_CODE) {
    throw new CouponError("El código histórico es de solo lectura.", 409);
  }
}

export const createCoupon = handle(async (req, res) => {
  const definition = normalizeCouponDefinition(req.body);
  if (definition.code === LEGACY_COUPON_CODE) throw new CouponError("El código pertenece a una promoción retirada.", 409);
  const catalog = await couponCatalog();
  const document = { ...definition, _id: definition.code, archivedAt: null, updatedAt: new Date().toISOString() };
  await catalog.insertOne(document);
  res.status(201).json(document);
});

export const updateCoupon = handle(async (req, res) => {
  const code = normalizeCoupon(req.params.code);
  guardPrimer10(code);
  const catalog = await couponCatalog();
  const definition = normalizeCouponDefinition({ ...req.body, code });
  const result = await runMongoTransaction(async (session) => {
    const current = await catalog.findOne({ _id: code, archivedAt: null }, { session });
    if (!current) return null;
    if ((current.assignmentMode ?? "general") !== definition.assignmentMode) {
      const assignments = await couponAssignments();
      if (await assignments.findOne({ code }, { session, projection: { _id: 1 } })) {
        throw new CouponError("La modalidad no se puede cambiar después de asignar el cupón.", 409);
      }
    }
    return catalog.findOneAndUpdate({ _id: code, archivedAt: null }, {
      $set: { ...definition, updatedAt: new Date().toISOString() }
    }, { returnDocument: "after", session });
  });
  if (!result) return res.sendStatus(404);
  res.json(result);
});

export const archiveCoupon = handle(async (req, res) => {
  const code = normalizeCoupon(req.params.code);
  guardPrimer10(code);
  const catalog = await couponCatalog();
  const result = await catalog.updateOne({ _id: code, archivedAt: null }, {
    $set: { enabled: false, archivedAt: new Date().toISOString() }
  });
  res.sendStatus(result.matchedCount ? 204 : 404);
});

export function getCouponCapabilities(_req, res) {
  res.set("Cache-Control", "no-store").json(couponCapabilities());
}

export const validateCoupon = handle(async (req, res) => {
  if (!couponEngineEnabled()) throw new CouponError("El motor de cupones está desactivado.", 409, "COUPON_ENGINE_DISABLED");
  const items = await calculateCanonicalOrderItems(req.body?.items);
  const aliases = await resolveCouponIdentity({
    userId: req.auth?.sub, accountEmail: req.auth?.email, email: req.body?.email, phone: req.body?.phone
  });
  const { assignmentId, ...snapshot } = await quoteManagedCoupon({
    code: req.body?.code, items, aliases, userId: req.auth?.sub
  });
  const subtotalCents = items.reduce((sum, item) => sum + Math.round(item.unitPrice * 100) * item.quantity, 0);
  res.set("Cache-Control", "no-store").json({ ...snapshot, subtotalCents });
});

export const listCouponAssignments = handle(async (req, res) => {
  const code = normalizeCoupon(req.params.code);
  const collection = await couponAssignments();
  const after = typeof req.query.after === "string" ? req.query.after : "";
  const filter = { code, ...(after ? { _id: { $gt: after } } : {}) };
  const rows = await collection.find(filter, { projection: { aliases: 0, userId: 0, claimToken: 0 } }).sort({ _id: 1 }).limit(31).toArray();
  const items = rows.slice(0, 30);
  const redemptions = await couponRedemptions();
  const customers = await getCollection(process.env.MONGODB_CUSTOMERS_COLLECTION ?? process.env.CUSTOMERS_COLLECTION ?? "customers");
  const customerIds = items.map(row => row.customerId).filter(id => ObjectId.isValid(id)).map(id => new ObjectId(id));
  const names = new Map((await customers.find({ _id: { $in: customerIds } }, {
    projection: { fullName: 1 }
  }).toArray()).map(customer => [String(customer._id), customer.fullName]));
  const usage = await redemptions.aggregate([
    { $match: { code, "snapshot.assignmentId": { $in: items.map(row => row._id) } } },
    { $group: { _id: { assignmentId: "$snapshot.assignmentId", state: "$state" }, count: { $sum: 1 } } }
  ]).toArray();
  res.set("Cache-Control", "no-store").json({
    items: items.map(row => ({
      ...row, customerName: names.get(row.customerId) ?? null,
      usage: Object.fromEntries(usage.filter(group => group._id.assignmentId === row._id).map(group => [group._id.state, group.count]))
    })),
    nextCursor: rows.length > 30 ? items.at(-1)._id : null
  });
});

export const createCouponAssignment = handle(async (req, res) => {
  const code = normalizeCoupon(req.params.code);
  guardPrimer10(code);
  const customerId = req.body?.customerId;
  if (typeof customerId !== "string" || !ObjectId.isValid(customerId)) throw new CouponError("Selecciona un cliente válido.");
  const catalog = await couponCatalog();
  const assignment = await runMongoTransaction(async (session) => {
    if (couponEngineEnabled()) await lockCouponLifecycle(session);
    const coupon = await catalog.findOne({ _id: code, assignmentMode: "manual" }, { session });
    if (!coupon) throw new CouponError("Selecciona un cupón de asignación manual.", 409);
    const identity = await customerCouponIdentity(customerId, session);
    const existing = await existingCustomerAssignment(code, identity, session);
    if (existing?.customerId === identity.id && existing.userId) return existing;
    if (existing && existing.customerId !== identity.id) throw new CouponError("Esta identidad ya tiene una asignación.", 409);
    const issue = await manualAssignmentIssue(coupon, identity, session);
    if (issue) throw new CouponError(issue, 409);
    if (existing) {
      const assignments = await couponAssignments();
      return assignments.findOneAndUpdate({ _id: existing._id, userId: null }, {
        $set: { userId: identity.userId, boundAt: new Date().toISOString(), boundBy: req.auth.sub },
        $addToSet: { aliases: { $each: identity.aliases } }
      }, { session, returnDocument: "after" });
    }
    return assignCoupon(coupon, { customerId: identity.id, userId: identity.userId, aliases: identity.aliases, actor: req.auth.sub }, session);
  });
  const { aliases, userId, claimToken, ...result } = assignment;
  res.set("Cache-Control", "no-store").json(result);
});

export const listCustomerCouponOptions = handle(async (req, res) => {
  const customerId = req.params.customerId;
  if (!ObjectId.isValid(customerId)) throw new CouponError("Cliente no válido.");
  res.set("Cache-Control", "no-store").json({ items: await customerAssignmentOptions(customerId) });
});

export const listCustomerCouponSummary = handle(async (req, res) => {
  const customerId = req.params.customerId;
  if (!ObjectId.isValid(customerId)) throw new CouponError("Cliente no válido.");
  const summaries = await customerCouponSummaries([customerId]);
  res.set("Cache-Control", "no-store").json({ items: summaries.get(customerId) ?? [] });
});
