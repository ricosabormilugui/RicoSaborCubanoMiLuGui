import { runMongoTransaction } from "../lib/mongo.js";
import { sendOperationalEmail } from "../services/email.service.js";
import { hashPassword, signToken, verifyPassword } from "../lib/auth.js";
import { getRequiredEnv } from "../lib/env.js";
import { validatePassword } from "../lib/password-policy.js";
import {
  PASSWORD_RECOVERY_GENERIC_MESSAGE,
  PASSWORD_RESET_INVALID_MESSAGE
} from "../config/password-recovery.config.js";
import { logger } from "../lib/logger.js";
import {
  createUser,
  findUserByEmail,
  promoteUserToAdmin
} from "../repositories/users.repository.js";
import { linkGuestOrdersByEmailToUser } from "../repositories/orders.repository.js";
import { passwordRecoveryService } from "../services/password-recovery.service.js";
import { authenticateCredentials } from "../services/authentication.service.js";

export async function registerCustomer(req, res) {
  try {
    const { fullName, email, password } = req.body ?? {};
    if (!fullName || !email || !password) {
      return res.status(400).json({ error: "fullName, email and password are required" });
    }

    const passwordPolicy = validatePassword(password);
    if (!passwordPolicy.valid) {
      return res.status(400).json({ error: "PASSWORD_POLICY", message: passwordPolicy.message });
    }

    const existing = await findUserByEmail(email);
    if (existing) {
      return res.status(409).json({ error: "Email already registered" });
    }

    const passwordHash = hashPassword(password);
    const user = await runMongoTransaction(async session => {
      const created = await createUser({ fullName, email, passwordHash, role: "customer" }, { session });
      await sendOperationalEmail("account.welcome", created, { session });
      return created;
    });
    const linkedOrders = await linkGuestOrdersByEmailToUser(user.email, String(user._id));

    return res.status(201).json({
      userId: String(user._id),
      email: user.email,
      fullName: user.fullName,
      linkedOrders
    });
  } catch (error) {
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

export async function loginCustomer(req, res) {
  try {
    const { email, password } = req.body ?? {};
    if (!email || !password) {
      return res.status(400).json({ error: "email and password are required" });
    }

    const user = await authenticateCredentials(email, password);
    if (!user) {
      return res.status(401).json({ error: "Invalid credentials" });
    }

    const role = user.role === "admin" ? "admin" : "customer";
    const token = signToken({ sub: String(user._id), role, email: user.email });
    return res.status(200).json({ token, userId: String(user._id), role });
  } catch (error) {
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

export async function loginAdmin(req, res) {
  try {
    const { email, password } = req.body ?? {};
    if (!email || !password) {
      return res.status(400).json({ error: "email and password are required" });
    }

    const expectedEmail = process.env.ADMIN_EMAIL;
    const expectedPassword = process.env.ADMIN_PASSWORD;
    const hasEnvAdmin =
      Boolean(expectedEmail?.trim()) &&
      Boolean(expectedPassword?.trim()) &&
      email === expectedEmail &&
      password === expectedPassword;

    let adminEmail = email;

    if (!hasEnvAdmin) {
      const user = await findUserByEmail(email);
      if (!user || user.role !== "admin" || !verifyPassword(password, user.passwordHash)) {
        return res.status(401).json({ error: "Invalid admin credentials" });
      }

      adminEmail = user.email;
    }

    const token = signToken({ sub: `admin:${adminEmail}`, role: "admin", email: adminEmail });
    return res.status(200).json({ token, role: "admin" });
  } catch (error) {
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

export async function promoteAdmin(req, res) {
  try {
    const { email, bootstrapKey } = req.body ?? {};
    if (!email || !bootstrapKey) {
      return res.status(400).json({ error: "email and bootstrapKey are required" });
    }

    const expectedBootstrapKey = getRequiredEnv("ADMIN_BOOTSTRAP_KEY");
    if (bootstrapKey !== expectedBootstrapKey) {
      return res.status(401).json({ error: "Invalid bootstrap key" });
    }

    const promoted = await promoteUserToAdmin(email);
    if (!promoted) {
      return res.status(404).json({ error: "User not found" });
    }

    return res.status(200).json({ promoted: true, email: promoted.email, role: promoted.role });
  } catch (error) {
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

export async function getCustomerSession(req, res) {
  try {
    return res.status(200).json({
      userId: req.auth?.sub,
      email: req.auth?.email,
      role: req.auth?.role ?? "customer"
    });
  } catch (error) {
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

export async function checkEmailRegistered(req, res) {
  try {
    const email = String(req.query?.email ?? "").trim().toLowerCase();
    if (!email) {
      return res.status(400).json({ error: "email is required" });
    }
    const user = await findUserByEmail(email);
    return res.status(200).json({ exists: Boolean(user) });
  } catch (error) {
    return res.status(500).json({ error: error.message ?? "Unexpected error" });
  }
}

export function createPasswordRecoveryHandlers(service = passwordRecoveryService) {
  return {
    async forgotPassword(req, res) {
      try {
        await service.requestReset(req.body?.email, req.body?.returnUrl);
      } catch (error) {
        // Never attach the submitted email, reset URL or token to logs.
        logger.error("auth.password_reset.request_failed", {
          error: error.message ?? "Unexpected error"
        });
      }

      return res.status(202).json({ message: PASSWORD_RECOVERY_GENERIC_MESSAGE });
    },

    async resetPassword(req, res) {
      try {
        const result = await service.resetPassword(req.body?.token, req.body?.password);

        if (result.reason === "password_policy") {
          return res.status(400).json({ error: "PASSWORD_POLICY", message: result.message });
        }

        if (!result.updated) {
          return res.status(400).json({ error: "INVALID_OR_EXPIRED_TOKEN", message: PASSWORD_RESET_INVALID_MESSAGE });
        }

        return res.status(200).json({ message: "Contraseña actualizada correctamente." });
      } catch (error) {
        logger.error("auth.password_reset.update_failed", {
          error: error.message ?? "Unexpected error"
        });
        return res.status(400).json({ error: "INVALID_OR_EXPIRED_TOKEN", message: PASSWORD_RESET_INVALID_MESSAGE });
      }
    }
  };
}

const passwordRecoveryHandlers = createPasswordRecoveryHandlers();
export const forgotPassword = passwordRecoveryHandlers.forgotPassword;
export const resetPassword = passwordRecoveryHandlers.resetPassword;
