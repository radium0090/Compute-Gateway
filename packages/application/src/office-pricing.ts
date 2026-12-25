/** Commercial preview only. These are NOT grants, balances, or Stripe prices.
 * Amounts are integer whole units in two independent price books. */
export const officePlans = [
  {
    id: 'Solo',
    USD: 29,
    JPY: 4480,
    seats: 1,
    agents: 1,
    rooms: 1,
    concurrent: 1,
    credits: 600,
    storageMB: 500,
    fileMB: 20,
    historyDays: 30,
  },
  {
    id: 'Team',
    USD: 99,
    JPY: 14800,
    seats: 5,
    agents: 3,
    rooms: 1,
    concurrent: 2,
    credits: 2200,
    storageMB: 5000,
    fileMB: 100,
    historyDays: 90,
  },
  {
    id: 'Business',
    USD: 199,
    JPY: 29800,
    seats: 10,
    agents: 8,
    rooms: 3,
    concurrent: 4,
    credits: 4600,
    storageMB: 20000,
    fileMB: 250,
    historyDays: 180,
  },
  {
    id: 'Scale',
    USD: 599,
    JPY: 89800,
    seats: 25,
    agents: 20,
    rooms: 10,
    concurrent: 8,
    credits: 14000,
    storageMB: 50000,
    fileMB: 500,
    historyDays: 365,
  },
] as const;

type Plan = (typeof officePlans)[number];
type PlanId = Plan['id'];
type Currency = 'JPY' | 'USD';

/** Proposed capabilities. UI previews cannot authorize hosted execution. */
export const proposedFeatures = {
  schedule: 'Solo',
  knowledge: 'Solo',
  personal: 'Solo',
  team: 'Team',
  notify: 'Team',
  commerce: 'Team',
  externalChat: 'Business',
  leaderApi: 'Business',
  byok: 'Business',
  audit: 'Business',
  departments: 'Business',
  hierarchy: 'Scale',
  adFree: 'Scale',
} as const satisfies Record<string, PlanId>;

export function includesPlannedFeature(
  plan: PlanId,
  feature: keyof typeof proposedFeatures,
) {
  const index = officePlans.findIndex((p) => p.id === plan);
  const minimum = officePlans.findIndex(
    (p) => p.id === proposedFeatures[feature],
  );
  return minimum >= 0 && index >= minimum;
}

/** Metered tools, hosting quotes and one-time top-ups never enter the recurring subtotal. */
export const officeExtras = [
  { id: 'agent', minimum: 'Team', USD: 9, JPY: 1480 },
  { id: 'room', minimum: 'Business', USD: 15, JPY: 2280 },
  { id: 'storage', minimum: 'Solo', USD: 5, JPY: 780 },
  { id: 'seat', minimum: 'Team', USD: 9, JPY: 1480 },
  { id: 'noAds', minimum: 'Solo', USD: 5, JPY: 780 },
] as const satisfies readonly {
  id: string;
  minimum: PlanId;
  USD: number;
  JPY: number;
}[];

type Extra = (typeof officeExtras)[number]['id'];

/** A bounded monthly illustration, never a purchase or subscription. */
export function previewOfficePlan(
  id: string,
  currency: Currency,
  options: Partial<Record<Extra, number>> = {},
) {
  const plan = officePlans.find((p) => p.id === id);
  if (!plan || !['JPY', 'USD'].includes(currency)) return undefined;
  let monthly: number = plan[currency];
  const extras = officeExtras.map((extra) => {
    const included =
      extra.id === 'noAds' && includesPlannedFeature(plan.id, 'adFree');
    const eligible =
      !included &&
      officePlans.findIndex((p) => p.id === plan.id) >=
        officePlans.findIndex((p) => p.id === extra.minimum);
    const count = options[extra.id] ?? 0;
    const max = eligible ? (extra.id === 'noAds' ? 1 : 10) : 0;
    return { id: extra.id, count, max, price: extra[currency] };
  });
  if (Object.keys(options).some((key) => !extras.some((e) => e.id === key)))
    return undefined;
  for (const extra of extras) {
    if (
      !Number.isSafeInteger(extra.count) ||
      extra.count < 0 ||
      extra.count > extra.max
    )
      return undefined;
    monthly += extra.count * extra.price;
  }
  return { billing: 'disabled', plan, currency, monthly, extras } as const;
}
