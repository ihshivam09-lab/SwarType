// Billing provider adapter for SwarType Pro.
// Ready to connect to Razorpay (Web / UPI / Cards) or Google Play Billing (Capacitor Android).
// Attach handlers on `window.SWARTYPE_BILLING = { checkout, restore }` in production.

export const PLANS = {
  INR: {
    symbol: "₹",
    monthly: 199,
    yearly: 1499,
    periodLabel: "/mo",
    providerHint: "Razorpay / Google Play Billing",
  },
  USD: {
    symbol: "$",
    monthly: 6,
    yearly: 49,
    periodLabel: "/mo",
    providerHint: "Google Play Billing / Cards",
  },
};

export async function startProCheckout({ currency = "INR", interval = "monthly" } = {}) {
  const custom = globalThis.SWARTYPE_BILLING?.checkout;
  if (typeof custom === "function") {
    return custom({ currency, interval });
  }
  const plan = PLANS[currency] || PLANS.INR;
  return {
    status: "unconfigured",
    message: `Ready to connect ${plan.providerHint} (${plan.symbol}${plan[interval]} ${interval}).`,
  };
}

export async function restorePurchases() {
  const custom = globalThis.SWARTYPE_BILLING?.restore;
  if (typeof custom === "function") {
    return custom();
  }
  return { status: "unconfigured", restored: false };
}
