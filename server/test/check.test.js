import assert from "node:assert/strict";
import { test } from "node:test";
import { checkText } from "../src/check.js";

const ids = (text) => checkText(text).flags.map((f) => f.id);

test("an ordinary job post raises nothing", () => {
  const post = `We need a logo for our bakery. Budget is $150, fixed price, paid through the platform
    with a milestone. Please share your portfolio. We would like to start next week.`;
  assert.deepEqual(checkText(post), { level: "none", flags: [] });
});

test("ordinary client messages raise nothing", () => {
  for (const text of [
    "Thanks for the draft, can you make the heading bigger? I will release the payment today.",
    "Can we have a call on Monday to discuss the project scope?",
    "The urgent part is the homepage; the rest can wait until next month.",
    "I paid for the experience package on your gig, when do we start?",
  ]) assert.deepEqual(ids(text), [], text);
});

test("classic scams are rated high", () => {
  const fee = checkText("Congratulations, you are hired! Kindly pay the registration fee of $30 to activate your account.");
  assert.equal(fee.level, "high");
  assert.ok(fee.flags.some((f) => f.id === "upfront_fee"));

  const cheque = checkText("I will send a cashier's check for $2000. Deposit the check and send back the difference.");
  assert.equal(cheque.level, "high");

  const code = checkText("To verify you, tell me the verification code we sent to your phone.");
  assert.deepEqual([code.level, code.flags[0].id], ["high", "sensitive_details"]);
});

test("each warning sign is recognised", () => {
  assert.deepEqual(ids("Message me on Telegram to continue"), ["off_platform"]);
  assert.deepEqual(ids("Send your CV to hr.recruit@gmail.com"), ["off_platform"]);
  assert.deepEqual(ids("We pay in USDT only"), ["unusual_payment"]);
  assert.deepEqual(ids("Apply here: bit.ly/3xJobs"), ["short_link"]);
  assert.deepEqual(ids("No experience needed, earn $500 daily"), ["too_good"]);
  assert.deepEqual(ids("Do a free sample of 3 pages first"), ["free_work"]);
  assert.deepEqual(ids("Limited slots, reply immediately"), ["pressure"]);
});

test("one weak sign is 'careful'; several add up to 'high'", () => {
  assert.equal(checkText("Apply here: bit.ly/3xJobs").level, "careful");
  assert.equal(checkText("Message me on Telegram to continue").level, "careful");
  assert.equal(checkText("No experience needed. Limited slots. Apply: bit.ly/x").level, "high");
});
