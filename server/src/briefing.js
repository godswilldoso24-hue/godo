// The daily briefing: who needs a message from the user today. It is built from
// the client list with fixed rules, so it needs no AI.

const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_MOVES = 3;

// status "reply": the client is waiting on the user. Always a move, longest wait first.
// status "waiting": the user is waiting on the client. A move once it has been quiet
// for followUpDays, longest quiet first.
export function buildBriefing(clients, now, followUpDays = 3) {
  const replies = clients
    .filter((c) => c.status === "reply")
    .sort((a, b) => a.status_since - b.status_since)
    .map((c) => ({ kind: "reply", clientId: c.id, name: c.name, platform: c.platform }));

  const followUps = clients
    .filter((c) => c.status === "waiting" && c.last_contact_at !== null)
    .map((c) => ({ c, daysQuiet: Math.floor((now - c.last_contact_at) / DAY_MS) }))
    .filter(({ daysQuiet }) => daysQuiet >= followUpDays)
    .sort((a, b) => b.daysQuiet - a.daysQuiet)
    .map(({ c, daysQuiet }) => ({ kind: "follow_up", clientId: c.id, name: c.name, platform: c.platform, daysQuiet }));

  const all = [...replies, ...followUps];
  return { moves: all.slice(0, MAX_MOVES), more: Math.max(0, all.length - MAX_MOVES) };
}
