import { Router } from "express";

import { BadRequestError } from "../domain/errors.js";
import { authedHandler } from "../http/handler.js";
import { auth } from "../http/middlewares/authenticate.js";
import { recordQuote, removeQuote } from "../services/quoteLinks.js";

interface QuoteBody {
  quoteId?: unknown;
  sparkleId?: unknown;
  replyId?: unknown;
}

function optionalId(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value) throw new BadRequestError("Invalid id");
  return value;
}

function requiredQuoteId(value: unknown): string {
  const id = optionalId(value);
  if (!id) throw new BadRequestError("Quote id is required");
  return id;
}

const router = Router();

router.post(
  "/",
  auth,
  authedHandler<Record<string, string>, QuoteBody>(async (req, res) => {
    await recordQuote(req.user.id, requiredQuoteId(req.body.quoteId));
    res.send({ success: true });
  }),
);

router.delete(
  "/",
  auth,
  authedHandler<Record<string, string>, QuoteBody>(async (req, res) => {
    const { quoteId, sparkleId, replyId } = req.body ?? {};
    await removeQuote(req.user.id, requiredQuoteId(quoteId), {
      sparkleId: optionalId(sparkleId),
      replyId: optionalId(replyId),
    });
    res.send({ success: true });
  }),
);

export default router;
