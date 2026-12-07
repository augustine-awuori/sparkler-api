import { ForbiddenError, NotFoundError, UpstreamError } from "../domain/errors.js";
import { isStreamRefusal, streamClient } from "./stream.js";

/**
 * Keeps `custom.quotes` on a quoted sparkle or reply in step. It lives here
 * because Stream won't let an app edit somebody else's post, which is what
 * almost every quote targets.
 */

interface Quoted {
  authorId: string;
  custom: Record<string, unknown>;
}

interface QuoteList {
  read(id: string): Promise<Quoted>;
  write(id: string, target: Quoted, quotes: string[]): Promise<unknown>;
}

const SPARKLE_LIST: QuoteList = {
  async read(id) {
    const { activity } = await streamClient().feeds.getActivity({ id });
    return { authorId: activity.user.id, custom: activity.custom ?? {} };
  },
  write: (id, { authorId }, quotes) =>
    streamClient().feeds.updateActivityPartial({
      id,
      user_id: authorId,
      set: { "custom.quotes": quotes },
    }),
};

const REPLY_LIST: QuoteList = {
  async read(id) {
    const { comment } = await streamClient().feeds.getComment({ id });
    return { authorId: comment.user.id, custom: comment.custom ?? {} };
  },
  // The server SDK has no partial update for comments, so `custom` goes back whole.
  write: (id, { authorId, custom }, quotes) =>
    streamClient().feeds.updateComment({
      id,
      user_id: authorId,
      custom: { ...custom, quotes },
      skip_push: true,
    }),
};

export interface QuoteTargetIds {
  sparkleId?: string | undefined;
  replyId?: string | undefined;
}

/** Adds the caller's quote to whatever it quotes, as Stream holds it, not as the request says. */
export async function recordQuote(callerId: string, quoteId: string): Promise<void> {
  const quote = await readQuote(quoteId);
  if (!quote) throw new NotFoundError("That quote doesn't exist");
  if (quote.user.id !== callerId) throw new ForbiddenError("Not your quote");

  const replyId = quote.custom?.["quoted_comment_id"];
  await rewriteLists(
    { sparkleId: quote.parent?.id, replyId: typeof replyId === "string" ? replyId : undefined },
    (quotes) => (quotes.includes(quoteId) ? quotes : [...quotes, quoteId]),
  );
}

/**
 * Takes a quote off its target's list. The targets come from the request because
 * a deleted quote can no longer say what it quoted. Anyone may drop a deleted
 * quote's id; a live one only its author.
 */
export async function removeQuote(
  callerId: string,
  quoteId: string,
  targets: QuoteTargetIds,
): Promise<void> {
  const quote = await readQuote(quoteId);
  if (quote && quote.user.id !== callerId) throw new ForbiddenError("Not your quote");

  await rewriteLists(targets, (quotes) => quotes.filter((id) => id !== quoteId));
}

/** Undefined once the quote is deleted. */
async function readQuote(quoteId: string) {
  const response = await unlessGone(() => streamClient().feeds.getActivity({ id: quoteId }));
  return response?.activity.deleted_at ? undefined : response?.activity;
}

async function rewriteLists(
  { sparkleId, replyId }: QuoteTargetIds,
  change: (quotes: string[]) => string[],
): Promise<void> {
  if (sparkleId) await rewriteList(SPARKLE_LIST, sparkleId, change);
  if (replyId) await rewriteList(REPLY_LIST, replyId, change);
}

async function rewriteList(
  list: QuoteList,
  id: string,
  change: (quotes: string[]) => string[],
): Promise<void> {
  const target = await unlessGone(() => list.read(id));
  if (!target) return;

  const held = target.custom["quotes"];
  const quotes = Array.isArray(held) ? held.filter((q): q is string => typeof q === "string") : [];
  const next = change(quotes);
  if (next.length === quotes.length) return;

  await unlessGone(() => list.write(id, target, next));
}

/** Undefined when Stream says there's no such thing; any other failure is Stream's. */
async function unlessGone<T>(call: () => Promise<T>): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    if (isStreamRefusal(error)) return undefined;
    throw new UpstreamError("Could not update that quote", error);
  }
}
