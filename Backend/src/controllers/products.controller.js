import { logger } from "../lib/logger.js";
import {
  createProduct,
  deleteProduct,
  findProductById,
  findPublicProductByIdentifier,
  listAllProducts,
  listPublicProducts,
  listRelatedPublicProducts,
  updateProduct
} from "../repositories/products.repository.js";
import { normalizeCategorySlug } from "../config/product-categories.config.js";
import { normalizeFoodInformation } from "../config/allergens.config.js";
import { normalizeProductCustomizationOptions, validateExtraFilling } from "../services/product-customization.service.js";
import { categoryExists } from "../repositories/categories.repository.js";


function normalizeImages(value, imageUrl = "") {
  const values = Array.isArray(value) ? value : [];
  return Array.from(new Set([imageUrl, ...values].map((item) => String(item ?? "").trim()).filter(Boolean)));
}

function normalizeIngredients(value) {
  if (Array.isArray(value)) return value.map((item) => String(item ?? "").trim()).filter(Boolean);
  return String(value ?? "").split(/\n|,/).map((item) => item.trim()).filter(Boolean);
}

function normalizeReviews(value) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => ({
    author: String(item?.author ?? "").trim(),
    rating: Number(item?.rating),
    comment: String(item?.comment ?? "").trim(),
    ...(item?.date ? { date: String(item.date) } : {})
  })).filter((item) => item.author && item.comment && Number.isFinite(item.rating) && item.rating >= 1 && item.rating <= 5);
}

function buildPayload(body = {}, { partial = false } = {}) {
  const payload = {};

  if (!partial || body.name !== undefined) payload.name = String(body.name ?? "").trim();
  if (!partial || body.description !== undefined) payload.description = String(body.description ?? "").trim();
  if (!partial || body.price !== undefined) payload.price = Number(body.price);
  if (body.onSale !== undefined) payload.onSale = body.onSale;
  if (!partial || body.category !== undefined) payload.category = normalizeCategorySlug(body.category);
  if (!partial || body.imageUrl !== undefined) payload.imageUrl = String(body.imageUrl ?? "").trim();
  if (!partial || body.images !== undefined) payload.images = normalizeImages(body.images, payload.imageUrl);
  if (!partial || body.ingredients !== undefined) payload.ingredients = normalizeIngredients(body.ingredients);
  if (!partial || body.foodInformation !== undefined) {
    const foodInformation = normalizeFoodInformation(body.foodInformation);
    payload.foodInformation = foodInformation.value;
    payload.foodInformationError = foodInformation.error ?? (foodInformation.unknown.length ? "allergen ids are invalid" : null);
  }
  if (!partial || body.reviews !== undefined) payload.reviews = normalizeReviews(body.reviews);
  if (!partial || body.customizationOptions !== undefined) {
    payload.customizationOptions = normalizeProductCustomizationOptions(body.customizationOptions);
    if (body.customizationOptions?.extraFilling != null) payload.customizationOptions.extraFilling = body.customizationOptions.extraFilling;
  }
  if (!partial || body.published !== undefined) payload.published = Boolean(body.published);
  if (!partial || body.trackStock !== undefined) payload.trackStock = Boolean(body.trackStock);
  if (!partial || body.stock !== undefined) payload.stock = Number(body.stock ?? 0);
  if (!partial || body.lowStockAlert !== undefined) payload.lowStockAlert = Number(body.lowStockAlert ?? 5);
  if (!partial || body.minimumQuantity !== undefined) payload.minimumQuantity = Number(body.minimumQuantity ?? 1);
  if (!partial || body.unitLabel !== undefined) payload.unitLabel = String(body.unitLabel ?? "").trim();
  if (!partial || body.available !== undefined) payload.available = Boolean(body.available);
  if (!partial || body.order !== undefined) payload.order = Number(body.order ?? 0);

  return payload;
}

function validateProduct(payload, { partial = false } = {}) {
  if (payload.onSale !== undefined && typeof payload.onSale !== "boolean") return "onSale must be boolean";
  if ((!partial || payload.name !== undefined) && (!payload.name || payload.name.length < 2)) {
    return "name is required";
  }

  if ((!partial || payload.price !== undefined) && (!Number.isFinite(payload.price) || payload.price < 0)) {
    return "price must be >= 0";
  }

  if ((!partial || payload.category !== undefined) && !payload.category) {
    return "category is required";
  }

  if ((!partial || payload.order !== undefined) && !Number.isFinite(payload.order)) {
    return "order must be numeric";
  }

  if ((!partial || payload.stock !== undefined) && (!Number.isFinite(payload.stock) || payload.stock < 0)) {
    return "stock must be >= 0";
  }

  if ((!partial || payload.lowStockAlert !== undefined) && (!Number.isFinite(payload.lowStockAlert) || payload.lowStockAlert < 0)) {
    return "lowStockAlert must be >= 0";
  }

  if ((!partial || payload.minimumQuantity !== undefined) && (!Number.isInteger(payload.minimumQuantity) || payload.minimumQuantity < 1)) {
    return "minimumQuantity must be an integer >= 1";
  }

  if (payload.foodInformationError) {
    return payload.foodInformationError;
  }

  return null;
}

function persistableProductPayload(payload) {
  const { foodInformationError, ...persistable } = payload;
  return persistable;
}

export async function getProducts(_req, res) {
  try {
    const products = await listPublicProducts();
    return res.status(200).json({ products });
  } catch (error) {
    logger.error("products.public.failed", { error: error.message ?? "Unexpected error" });
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

export async function getProductsForAdmin(_req, res) {
  try {
    const products = await listAllProducts();
    return res.status(200).json({ products });
  } catch (error) {
    logger.error("products.admin.list.failed", { error: error.message ?? "Unexpected error" });
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

export function createPublicProductHandler({
  findProduct = findPublicProductByIdentifier,
  listRelated = listRelatedPublicProducts
} = {}) {
  return async function getProductByIdentifier(req, res) {
    try {
      const product = await findProduct(req.params.identifier);
      if (!product) return res.status(404).json({ error: "Product not found" });
      const relatedProducts = await listRelated(product, 4);
      return res.status(200).json({ product, relatedProducts });
    } catch (error) {
      logger.error("products.public.detail.failed", { error: error.message ?? "Unexpected error" });
      return res.status(500).json({ error: error.message ?? "Unexpected error" });
    }
  };
}

export const getProductByIdentifier = createPublicProductHandler();

export async function getProductById(req, res) {
  try {
    const product = await findProductById(req.params.id);
    if (!product) return res.status(404).json({ error: "Product not found" });
    return res.status(200).json({ product });
  } catch (error) {
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

export async function createProductForAdmin(req, res) {
  try {
    const payload = buildPayload(req.body);
    const validationError = validateProduct(payload);
    if (validationError) return res.status(400).json({ error: validationError });
    if (!(await categoryExists(payload.category))) {
      return res.status(400).json({ error: "La categoría seleccionada no existe." });
    }

    const extraError = validateExtraFilling(payload);
    if (extraError) return res.status(400).json({ error: extraError });

    const product = await createProduct(persistableProductPayload(payload));
    return res.status(201).json({ product });
  } catch (error) {
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

export async function updateProductForAdmin(req, res) {
  try {
    const payload = buildPayload(req.body, { partial: true });
    const validationError = validateProduct(payload, { partial: true });
    if (validationError) return res.status(400).json({ error: validationError });
    if (payload.category !== undefined && !(await categoryExists(payload.category))) {
      return res.status(400).json({ error: "La categoría seleccionada no existe." });
    }

    if (payload.category !== undefined || payload.customizationOptions !== undefined) {
      const current = payload.category !== undefined && payload.customizationOptions !== undefined ? null : await findProductById(req.params.id);
      if (current || (payload.category !== undefined && payload.customizationOptions !== undefined)) {
        const extraError = validateExtraFilling({ ...current, ...payload, customizationOptions: payload.customizationOptions ?? {
          ...normalizeProductCustomizationOptions(current?.customizationOptions), extraFilling: current?.customizationOptions?.extraFilling
        } });
        if (extraError) return res.status(400).json({ error: extraError });
      }
    }

    const product = await updateProduct(req.params.id, persistableProductPayload(payload));
    if (!product) return res.status(404).json({ error: "Product not found" });

    return res.status(200).json({ product });
  } catch (error) {
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

export async function deleteProductForAdmin(req, res) {
  try {
    const deleted = await deleteProduct(req.params.id);
    if (!deleted) return res.status(404).json({ error: "Product not found" });

    return res.status(200).json({ deleted: true });
  } catch (error) {
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

