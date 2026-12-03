import { createHash, randomUUID } from "node:crypto";
import { fetchWithTimeout } from "../lib/fetch-with-timeout.js";
import { ensureIndexes, getCollection } from "../lib/mongo.js";
import { logger } from "../lib/logger.js";

const COLLECTION = "email_deliveries";
const LEASE_MS = 120_000;
const RETRY_WINDOW_MS = 23 * 60 * 60_000;
const RETRY_DELAYS = [60_000, 5 * 60_000, 20 * 60_000];
const ACTIVE_STATES = ["pending", "retry_pending"];
const hash = (value) => createHash("sha256").update(value).digest("hex");
let indexesReady;

async function getDeliveries() {
  const collection = await getCollection(COLLECTION);
  indexesReady ??= ensureIndexes(collection, [
    { keys: { state: 1, nextAttemptAt: 1 }, options: { name: "email_delivery_due" } },
    { keys: { event: 1, entityId: 1 }, options: { name: "email_delivery_entity" } }
  ]).catch((error) => {
    indexesReady = undefined;
    throw error;
  });
  await indexesReady;
  return collection;
}

export function emailResult(state, warning = null, details = {}) {
  return { sent: state === "accepted" || state === "delivered", state, warning, ...details };
}

function publicResult(job) {
  return emailResult(job.state, job.error ?? (job.state === "pending" ? "notification-pending" : null), {
    role: job.role, deliveryId: job._id, ...(job.providerId ? { providerId: job.providerId } : {})
  });
}

function retryAfterMs(value, now = Date.now()) {
  if (!value) return 0;
  const seconds = Number(value);
  return Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : Math.max(0, Date.parse(value) - now) || 0;
}

function readProviderResponse(url, options, { timeoutMs }) {
  return fetchWithTimeout(url, options, {
    timeoutMs,
    fetchImpl: async (target, params) => {
      const response = await fetch(target, params);
      const body = await response.json().catch(error => {
        if (error?.name === "AbortError") throw error;
        return {};
      });
      return { ok: response.ok, status: response.status, headers: response.headers, resultBody: body };
    }
  });
}

export async function sendResendEmail(payload, id, { env = process.env, request = readProviderResponse } = {}) {
  const apiKey = String(env.RESEND_API_KEY ?? "").trim();
  if (!apiKey) return { state: "failed", error: "email-configuration" };
  const time = Number(env.RESEND_TIMEOUT_MS ?? env.EXTERNAL_HTTP_TIMEOUT_MS ?? 8000);
  let response;
  try {
    response = await request("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": id },
      body: JSON.stringify(payload)
    }, { timeoutMs: Number.isFinite(time) ? Math.min(Math.max(500, time), 60_000) : 8000 });
  } catch (error) {
    return { state: "failed", error: error?.code === "EXTERNAL_TIMEOUT" ? "email-timeout" : "email-network", retryable: true };
  }
  const body = response.resultBody ?? await response.json().catch(() => ({}));
  if (response.ok) return { state: "accepted", providerId: typeof body?.id === "string" ? body.id : null };
  return {
    state: "failed",
    error: `email-provider-${response.status}`,
    retryable: response.status === 408 || response.status === 429 || response.status >= 500 ||
      (response.status === 409 && body?.name === "concurrent_idempotent_requests"),
    retryAfter: retryAfterMs(response.headers.get("Retry-After"))
  };
}

const retiredPolicy = { $or: [
  { event: { $in: ["order.payment_reminder", "order.expired_admin", "order.recovery", "contact.acknowledged"] } },
  { event: "order.status", $or: [
    { occurrence: "delivered" },
    { "payload.subject": / (?:está en preparación|ha sido entregado)$/i }
  ] }
] };

async function skipRetired(collection, now, id) {
  await collection.updateMany({
    ...(id ? { _id: id } : {}),
    state: { $in: ACTIVE_STATES },
    ...retiredPolicy
  }, {
    $set: { state: "skipped", error: "email-policy-retired", updatedAt: now, settledAt: now, nextAttemptAt: null },
    $unset: { leaseId: "", payload: "" }
  });
}

export function createEmailDeliveryService({
  collectionProvider = getDeliveries, transport = sendResendEmail, clock = () => new Date(), env = process.env
} = {}) {
  async function attempt(collection, id, ephemeralPayload) {
    const now = clock();
    // An expired lease can only be reclaimed within Resend's idempotency window.
    const job = await collection.findOneAndUpdate({
      _id: id, state: { $in: ACTIVE_STATES }, nextAttemptAt: { $lte: now },
      $or: [{ attempts: 0 }, { expiresAt: { $gt: now } }],
      $nor: [retiredPolicy],
      $expr: { $lt: ["$attempts", "$maxAttempts"] },
      ...(ephemeralPayload ? {} : { payload: { $exists: true } })
    }, [{
      $set: {
        state: "pending", leaseId: randomUUID(), nextAttemptAt: new Date(now.getTime() + LEASE_MS),
        lastAttemptAt: now, updatedAt: now,
        expiresAt: { $cond: [{ $eq: ["$attempts", 0] }, new Date(now.getTime() + RETRY_WINDOW_MS), "$expiresAt"] },
        attempts: { $add: ["$attempts", 1] }
      }
    }], { returnDocument: "after" });
    if (!job) {
      await skipRetired(collection, now, id);
      return publicResult(await collection.findOne({ _id: id }));
    }

    const result = await transport(ephemeralPayload ?? job.payload, job._id, { env });
    const finishedAt = clock();
    const availableDelay = RETRY_DELAYS[job.attempts - 1];
    const retryAt = availableDelay && new Date(finishedAt.getTime() + Math.max(availableDelay, result.retryAfter ?? 0));
    const retry = result.retryable && job.attempts < job.maxAttempts && retryAt && retryAt < job.expiresAt;
    const update = {
      state: retry ? "retry_pending" : result.state,
      error: result.error ?? null,
      ...(result.error ? { lastError: result.error } : {}),
      providerId: result.providerId ?? null,
      updatedAt: finishedAt,
      ...(retry ? {} : { settledAt: finishedAt }),
      nextAttemptAt: retry ? retryAt : null
    };
    const finished = await collection.findOneAndUpdate({ _id: id, leaseId: job.leaseId }, {
      $set: update,
      $unset: retry ? { leaseId: "" } : { leaseId: "", payload: "" }
    }, { returnDocument: "after" });
    return publicResult(finished ?? await collection.findOne({ _id: id }));
  }

  async function record({ event, entityId, occurrence = "", role, recipient, payload, skip, failure, singleAttempt = false }, { session } = {}) {
    const address = String(recipient ?? "").trim();
    const effectiveRecipient = env.APP_ENV?.trim().toLowerCase() === "staging" ? String(env.STAGING_EMAIL_TO ?? "").trim() : address;
    const id = hash(JSON.stringify([event, String(entityId), String(occurrence), role, address.toLowerCase(), effectiveRecipient.toLowerCase()]));
    const now = clock();
    const missingConfiguration = !String(env.RESEND_API_KEY ?? "").trim() || !effectiveRecipient || !payload?.from;
    const reason = failure ?? skip ?? (!address ? "email-no-recipient" : missingConfiguration ? "email-configuration" : null);
    const job = {
      event, entityId: String(entityId), occurrence: String(occurrence), role,
      recipientHash: address ? hash(address.toLowerCase()) : null,
      state: failure ? "failed" : reason ? "skipped" : "pending", error: reason, attempts: 0,
      maxAttempts: singleAttempt ? 1 : RETRY_DELAYS.length + 1,
      createdAt: now, updatedAt: now, nextAttemptAt: reason ? null : now,
      ...(singleAttempt ? { singleAttempt: true } : {}),
      expiresAt: new Date(now.getTime() + RETRY_WINDOW_MS),
      ...(reason ? { settledAt: now } : !singleAttempt ? { payload: JSON.parse(JSON.stringify(payload)) } : {})
    };
    const collection = await collectionProvider();
    await collection.updateOne({ _id: id }, { $setOnInsert: job }, { upsert: true, session }).catch(error => {
      if (session || error?.code !== 11000) throw error;
    });
    return { collection, id };
  }

  async function enqueue(descriptor, session) {
    const { collection, id } = await record(descriptor, { session });
    return publicResult(await collection.findOne({ _id: id }, { session }));
  }

  async function deliver(descriptor) {
    let id;
    try {
      const recorded = await record(descriptor);
      id = recorded.id;
      return await attempt(recorded.collection, id, descriptor.singleAttempt ? descriptor.payload : undefined);
    } catch (error) {
      logger.warn("email.delivery.store_failed", { event: descriptor.event, entityId: String(descriptor.entityId), code: Number(error?.code) || undefined });
      return emailResult("failed", "email-audit-unavailable", { role: descriptor.role, deliveryId: id });
    }
  }

  async function retryDue({ limit = 20 } = {}) {
    const collection = await collectionProvider();
    const now = clock();
    await skipRetired(collection, now);
    await collection.updateMany({
      state: { $in: ACTIVE_STATES }, nextAttemptAt: { $lte: now },
      $or: [
        { attempts: { $gt: 0 }, expiresAt: { $lte: now } },
        { $expr: { $gte: ["$attempts", "$maxAttempts"] } },
        { singleAttempt: true, createdAt: { $lte: new Date(now.getTime() - LEASE_MS) } }
      ]
    }, {
      $set: { state: "failed", error: "email-retry-window-ended", updatedAt: now, settledAt: now, nextAttemptAt: null },
      $unset: { leaseId: "", payload: "" }
    });
    const jobs = await collection.find({
      state: { $in: ACTIVE_STATES }, nextAttemptAt: { $lte: now }, payload: { $exists: true },
      $or: [{ attempts: 0 }, { expiresAt: { $gt: now } }]
    }).sort({ nextAttemptAt: 1 }).limit(limit).toArray();
    const results = [];
    for (const job of jobs) {
      try {
        results.push({ ...(await attempt(collection, job._id)), event: job.event, entityId: job.entityId });
      } catch {
        logger.warn("email.delivery.retry_audit_failed", { deliveryId: job._id });
      }
    }
    return results;
  }

  async function findResults(event, entityId) {
    const collection = await collectionProvider();
    return (await collection.find({ event, entityId: String(entityId) }).sort({ createdAt: -1 }).toArray()).map(publicResult);
  }

  return { enqueue, deliver, retryDue, findResults };
}

export const emailDeliveryService = createEmailDeliveryService();
