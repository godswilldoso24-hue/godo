// Scam and time-waster check. It runs on fixed rules, so it costs nothing per
// use and works without an AI key. It catches common, well-known patterns; it
// cannot judge a message it has no rule for.

const RULES = [
  {
    id: "upfront_fee",
    weight: 3,
    title: "Asks you to pay before you can work",
    why: "Real clients pay you. A registration, training or deposit fee to get a job is one of the most common scams.",
    pattern: /\b(registration|training|security|processing|activation|onboarding|verification|membership|refundable)\s+(fee|deposit|charge|payment)s?\b|\bpay\s+(a|the|an|your)\s+(small\s+)?(fee|deposit)\b|\bbuy\s+(the|your(\s+own)?)\s+(equipment|software|starter\s+kit|laptop)\b/i,
  },
  {
    id: "sensitive_details",
    weight: 3,
    title: "Mentions passwords, codes or bank details",
    why: "Never share a password, a verification code, card details or ID documents with someone you met through a job post.",
    pattern: /\b(bank\s+(account|details|login|statement)|card\s+(number|details)|cvv|social\s+security|ssn|passport|national\s+id|id\s+card|driver'?s\s+licen[cs]e|otp|verification\s+code|one[-\s]time\s+(code|password)|login\s+(details|credentials)|your\s+password)\b/i,
  },
  {
    id: "overpayment",
    weight: 3,
    title: "Talks about sending money back",
    why: "In an overpayment scam the first payment is fake or gets reversed, after you have sent real money back.",
    pattern: /\boverpa(y|id|yment)\b|\b(send|wire|transfer|refund)\s+(me\s+)?(back\s+)?the\s+(difference|rest|balance|extra|remainder)\b|\bcashier'?s\s+che(ck|que)\b|\bdeposit\s+the\s+che(ck|que)\b/i,
  },
  {
    id: "unusual_payment",
    weight: 2,
    title: "Uses a payment method that is hard to trace",
    why: "Gift cards, crypto and money-transfer services cannot be reversed and give you no protection if the buyer disappears.",
    pattern: /\b(gift\s?cards?|crypto(currency)?|bitcoin|btc|usdt|western\s+union|moneygram|cash\s?app|zelle|friends\s+and\s+family)\b/i,
  },
  {
    id: "off_platform",
    weight: 2,
    title: "Wants to move the chat or the payment somewhere else",
    why: "Freelance platforms protect your payment only while you stay on them. Moving to another app or a personal email early is a common way scams start.",
    pattern: /\b(telegram|whats\s?app|skype|signal|hangouts|google\s+chat|discord)\b|\b(outside|off)\s+(of\s+)?(upwork|fiverr|the\s+platform|this\s+platform)\b|\b[\w.+-]+@(gmail|yahoo|outlook|hotmail|proton(mail)?|aol)\.[a-z.]+\b|\bt\.me\//i,
  },
  {
    id: "short_link",
    weight: 1,
    title: "Contains a shortened link",
    why: "A shortened link hides where it really goes. Do not sign in or download anything through one.",
    pattern: /\b(bit\.ly|tinyurl\.com|cutt\.ly|rb\.gy|is\.gd|shorturl\.at|t\.co|goo\.gl)\//i,
  },
  {
    id: "too_good",
    weight: 1,
    title: "Promises easy or guaranteed money",
    why: "Offers that need no skill and promise fixed earnings are usually bait.",
    pattern: /\bno\s+(experience|skills?)\s+(is\s+)?(needed|required|necessary)\b|\beasy\s+money\b|\bguaranteed\s+(income|earnings|payment|salary)\b|\bearn\s+(up\s+to\s+)?[$€£]\s?\d[\d,.]*\s*(daily|weekly|per\s+day|a\s+day|per\s+week|a\s+week)\b/i,
  },
  {
    id: "free_work",
    weight: 1,
    title: "Asks for unpaid work first",
    why: "A small paid test is normal. A free sample of real work often means the client collects free work from many people and hires none.",
    pattern: /\b(free|unpaid)\s+(sample|trial|test|mock[-\s]?up|draft)\b|\bwork\s+for\s+free\b|\bwithout\s+(any\s+)?pay(ment)?\b|\bprove\s+yourself\s+first\b/i,
  },
  {
    id: "pressure",
    weight: 1,
    title: "Pushes you to decide fast",
    why: "Pressure to act immediately is used to stop you from checking the offer properly.",
    pattern: /\bact\s+(now|fast)\b|\b(reply|respond|pay|send)\s+(immediately|right\s+away|right\s+now)\b|\blimited\s+(slots?|spots?|positions?)\b|\btoday\s+only\b|\bhurry\b/i,
  },
];

// level: "none" (no warning signs found), "careful", or "high"
export function checkText(text) {
  const flags = RULES.filter((rule) => rule.pattern.test(text));
  const score = flags.reduce((sum, rule) => sum + rule.weight, 0);
  const level = score >= 3 ? "high" : score >= 1 ? "careful" : "none";
  return { level, flags: flags.map(({ id, title, why }) => ({ id, title, why })) };
}
