"use strict";

// Inspect only typed, final RPC failures from the local backend. Never inspect
// turn items, prompts, tool output, stderr, or successful thread history.
function sessionEvent(message, requestMethod) {
  let error;
  if (message.method === "error") {
    if (message.params?.willRetry !== false) return;
    error = message.params?.error;
  } else if (message.method === "turn/completed") {
    const turn = message.params?.turn;
    if (turn?.status === "completed") return "clear";
    if (turn?.status !== "failed") return;
    error = turn.error;
  } else if (message.method === "account/login/completed" && message.params?.success === true) {
    return "clear";
  } else if (!message.method && ["turn/start", "turn/steer", "account/read"].includes(requestMethod)) {
    error = message.error;
  } else return;
  if (!error) return;
  const text = [error.code, error.message, error.codexErrorInfo, error.data?.code, error.additionalDetails]
    .filter(x => typeof x === "string").map(x => x.slice(0, 2048)).join(" ");
  if (/\b(?:429|403|quota|rate.?limit|usage.?limit|too many requests|forbidden)\b/i.test(text)) return;
  if (/refresh_token_(?:revoked|reused|invalidated)|refresh token.{0,64}(?:revoked|already (?:been )?used|invalidated)|session.{0,16}revoked/i.test(text)) return "revoked";
  if (/refresh_token_expired|(?:refresh token|session).{0,32}expired/i.test(text)) return "expired";
  if (/refresh[_ ]token.{0,32}(?:empty|missing)|(?:empty|missing).{0,32}refresh[_ ]token/i.test(text)) return "login";
  if (/\b(?:invalid_grant|unauthenticated|not logged in|please (?:log|sign) in again|authentication required)\b/i.test(text)
    || /(?:401\b.*unauthorized|unauthorized.*\b401)/i.test(text)) return "login";
}
module.exports = { sessionEvent };
