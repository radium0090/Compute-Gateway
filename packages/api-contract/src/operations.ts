import { Type, type Static } from '@sinclair/typebox';
const id = Type.String({ format: 'uuid' });
const time = Type.String({ format: 'date-time' });
const closed = { additionalProperties: false };
const quota = Type.Integer({ minimum: 1, maximum: 999 });
const draft = Type.Object(
  {
    advertiser: Type.String({ minLength: 1, maxLength: 60 }),
    headline: Type.String({ minLength: 1, maxLength: 90 }),
    destination: Type.String({ minLength: 10, maxLength: 512 }),
    locale: Type.Union([
      Type.Literal('ja'),
      Type.Literal('zh'),
      Type.Literal('en'),
    ]),
    startsAt: time,
    endsAt: time,
  },
  closed,
);
/** One authenticated administrator action. Never accept a recipient or monetary amount. */
export const OperatorSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal('trial'),
      id,
      tenant: id,
      expected: quota,
      limit: quota,
    },
    closed,
  ),
  Type.Object(
    {
      kind: Type.Literal('credits'),
      id,
      tenant: id,
      expected: Type.Integer({ minimum: 0, maximum: 1000000 }),
      delta: Type.Integer({ minimum: -100000, maximum: 100000 }),
      reason: Type.Union([Type.Literal('grant'), Type.Literal('correction')]),
    },
    closed,
  ),
  Type.Object(
    {
      kind: Type.Literal('reply'),
      id,
      inquiry: id,
      text: Type.String({ minLength: 1, maxLength: 4000 }),
    },
    closed,
  ),
  Type.Object({ kind: Type.Literal('sponsor'), id, draft }, closed),
  Type.Object(
    {
      kind: Type.Literal('placement'),
      id,
      campaign: id,
      enabled: Type.Boolean(),
    },
    closed,
  ),
]);
export type OperatorInput = Static<typeof OperatorSchema>;
