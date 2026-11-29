// Daily allowance per install, enforced on the server so the extension cannot bypass it.
// Counts live in memory for now: they reset when the server restarts. A database replaces
// this once real accounts exist.

const utcDay = (now) => new Date(now).toISOString().slice(0, 10);

export function createUsageTracker({ dailyLimit, now = () => Date.now() }) {
  const counts = new Map();
  let currentDay = utcDay(now());

  function rollover() {
    const day = utcDay(now());
    if (day !== currentDay) {
      counts.clear();
      currentDay = day;
    }
  }

  return {
    remaining(installId) {
      rollover();
      return Math.max(0, dailyLimit - (counts.get(installId) ?? 0));
    },
    // Returns true and records one use, or false when today's allowance is spent.
    tryConsume(installId) {
      rollover();
      const used = counts.get(installId) ?? 0;
      if (used >= dailyLimit) return false;
      counts.set(installId, used + 1);
      return true;
    },
    refund(installId) {
      const used = counts.get(installId) ?? 0;
      if (used > 0) counts.set(installId, used - 1);
    },
    resetsAt() {
      rollover();
      return new Date(`${currentDay}T00:00:00Z`).getTime() + 24 * 60 * 60 * 1000;
    },
  };
}
