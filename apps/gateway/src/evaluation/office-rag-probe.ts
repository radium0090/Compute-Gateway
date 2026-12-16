import { officeSemanticDistanceLimit } from '@rax-digital/domain';

const sources = [
  {
    id: 'ja-expenses',
    text: '経費精算では、領収書の原本を会計担当に提出してください。',
  },
  {
    id: 'ja-leave',
    text: '有給休暇は前の週の金曜日までに、勤怠システムから申請してください。',
  },
  {
    id: 'zh-orders',
    text: '商品入库后会安排发货。到货时间尚未确定，请不要提前向客户承诺日期。',
  },
  {
    id: 'zh-assets',
    text: '对外发布必须使用已审核的品牌海报。原始设计稿只允许内部人员查看。',
  },
] as const;

const questions = [
  {
    id: 'ja-expenses-paraphrase',
    phrase:
      '仕事で立て替えたお金を戻してもらうには、支払いを証明する書類を誰に渡せばいい？',
    expected: 'ja-expenses',
  },
  {
    id: 'ja-leave-paraphrase',
    phrase: '来週休みを取りたい。いつまでに、どこで手続きする？',
    expected: 'ja-leave',
  },
  {
    id: 'zh-orders-paraphrase',
    phrase: '顾客问哪天能收到买的东西，我们现在能给他一个具体时间吗？',
    expected: 'zh-orders',
  },
  {
    id: 'zh-assets-paraphrase',
    phrase: '给社交媒体用的宣传图，能不能拿还没批准的初版？',
    expected: 'zh-assets',
  },
  { id: 'ja-irrelevant', phrase: '木星には輪がありますか？', expected: null },
  { id: 'zh-irrelevant', phrase: '怎样给兔子剪指甲？', expected: null },
] as const;

function unit(vector: readonly number[], dimensions: number) {
  if (
    vector.length !== dimensions ||
    vector.some((value) => !Number.isFinite(Math.fround(value)))
  )
    throw new Error('Invalid evaluation embedding');
  const norm = Math.hypot(...vector);
  if (norm === 0) throw new Error('Empty evaluation embedding');
  return vector.map((value) => Math.fround(value / norm));
}

function distance(left: readonly number[], right: readonly number[]) {
  // Match pgvector cosine ranking using the same float32 inputs.
  const dot = left.reduce(
    (sum, value, index) => sum + value * (right[index] ?? 0),
    0,
  );
  return 1 - dot / (Math.hypot(...left) * Math.hypot(...right));
}

export async function probeOfficeRag(client: {
  readonly dimensions: number;
  embed(input: readonly string[]): Promise<readonly (readonly number[])[]>;
}) {
  const inputs = [
    ...sources.map(({ text }) => text),
    ...questions.map(({ phrase }) => phrase),
  ];
  const result = await client.embed(inputs);
  if (result.length !== inputs.length)
    throw new Error('Incomplete evaluation embeddings');
  const vectors = result.map((vector) => unit(vector, client.dimensions));
  const cases = questions.map((entry, index) => {
    const question = vectors[index + sources.length] ?? [];
    const best = sources
      .map((document, position) => ({
        id: document.id,
        distance: distance(vectors[position] ?? [], question),
      }))
      .sort((a, b) => a.distance - b.distance || a.id.localeCompare(b.id))[0];
    const actual =
      best !== undefined && best.distance <= officeSemanticDistanceLimit
        ? best.id
        : null;
    return {
      case: entry.id,
      expected: entry.expected,
      actual,
      distance: best?.distance ?? null,
      passed: actual === entry.expected,
    };
  });
  return { passed: cases.every((entry) => entry.passed), cases };
}
