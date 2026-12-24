import type {
  OfficeMaterialLimits,
  OfficeMaterialRepository,
  OfficeMaterialSummary,
  TenantId,
} from '@rax-digital/domain';
import {
  hasOfficeTextControls,
  isOfficeTextTitle,
  officeTextExtensions,
} from './office-text.js';

export const officeTrialMaterialLimits: OfficeMaterialLimits = Object.freeze({
  maxBytes: 10 * 1024 * 1024,
  maxFiles: 25,
  maxFileBytes: 2 * 1024 * 1024,
});

export interface OfficeMaterialCitation {
  readonly id: string;
  readonly title: string;
  readonly line: number;
  readonly excerpt: string;
}

// ICU segmentation avoids sending the whole chat question as an exact match
// for Japanese/Chinese, where terms often have no surrounding spaces.
const segmenter = new Intl.Segmenter('und', { granularity: 'word' });
const filler = new Set([
  'about',
  'does',
  'from',
  'please',
  'tell',
  'that',
  'the',
  'what',
  'when',
  'where',
  'which',
  'with',
  'would',
  'これ',
  'こと',
  'について',
  'ください',
  'です',
  'ます',
  '教える',
  '教え',
  '知り',
  'たい',
  '教えて',
  '教えてください',
  '請問',
  '请问',
  '什么',
  '怎么',
  '如何',
  '告诉',
  '多少',
  '一下',
  '請告訴',
  '请告诉',
  '是的',
  'どれ',
  'くらい',
]);

function evidenceTerms(phrase: string): readonly string[] {
  const query = phrase.trim().toLowerCase();
  if (!query || query.length > 120 || hasOfficeTextControls(query)) return [];
  const terms = new Set<string>();
  const compounds = new Set<string>();
  let previous = '';
  for (const { isWordLike, segment } of segmenter.segment(query)) {
    if (!isWordLike || filler.has(segment) || !/\p{L}/u.test(segment)) {
      previous = '';
      continue;
    }
    const pair = previous + segment;
    // Some ICU dictionaries split compound terms such as 退货. Keep the
    // adjacent pair, but don't join across whitespace or punctuation.
    if (
      previous &&
      /^\p{Script=Han}{2}$/u.test(pair) &&
      /^\p{Script=Han}$/u.test(previous) &&
      /^\p{Script=Han}$/u.test(segment)
    )
      compounds.add(pair);
    if (segment.length >= 2) terms.add(segment);
    previous = segment;
  }
  const keywords = [
    ...compounds,
    ...[...terms].sort((a, b) => b.length - a.length),
  ];
  if (keywords.length === 0) return [];
  return [...new Set([query, ...keywords])].slice(0, 5);
}

/** Explicit uploads only. Neither the search phrase nor the results are persisted. */
export class OfficeMaterialsService {
  public constructor(
    private readonly repository: OfficeMaterialRepository,
    private readonly id: () => string,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  public async list(tenant: TenantId) {
    const files = await this.repository.list(tenant);
    return {
      files,
      usedBytes: files.reduce((total, entry) => total + entry.bytes, 0),
      limits: officeTrialMaterialLimits,
      extensions: officeTextExtensions,
    };
  }

  public read(tenant: TenantId, id: string) {
    return this.repository.find(tenant, id);
  }

  public delete(tenant: TenantId, id: string) {
    return this.repository.remove(tenant, id);
  }

  public async upload(
    tenant: TenantId,
    input: {
      readonly title: string;
      readonly project?: string;
      readonly content: string;
    },
  ): Promise<
    | { readonly status: 'saved'; readonly file: OfficeMaterialSummary }
    | { readonly status: 'full' | 'invalid' | 'too_large' | 'unavailable' }
  > {
    const { content } = input;
    const title = input.title.trim();
    const project = input.project?.trim() ?? '';
    if (
      !isOfficeTextTitle(title) ||
      project.length > 100 ||
      /[\t\r\n]/u.test(project) ||
      hasOfficeTextControls(project) ||
      content.trim() === ''
    )
      return { status: 'invalid' };
    const bytes = new TextEncoder().encode(content).byteLength;
    if (bytes > officeTrialMaterialLimits.maxFileBytes)
      return { status: 'too_large' };
    if (hasOfficeTextControls(content)) return { status: 'invalid' };
    const file = {
      id: this.id(),
      title,
      project,
      bytes,
      createdAt: this.clock(),
    };
    const status = await this.repository.add(
      tenant,
      { ...file, content },
      officeTrialMaterialLimits,
    );
    return status === 'saved' ? { status, file } : { status };
  }

  public async search(
    tenant: TenantId,
    phrase: string,
  ): Promise<readonly OfficeMaterialCitation[]> {
    const query = phrase.trim().toLowerCase();
    if (query === '' || query.length > 120 || hasOfficeTextControls(query))
      return [];
    const candidates = await this.repository.match(tenant, query);
    return candidates.flatMap((file) => {
      const lines = file.content.split(/\r\n|\r|\n/u);
      const matched = lines.findIndex((line) =>
        line.toLowerCase().includes(query),
      );
      if (matched < 0 && !file.title.toLowerCase().includes(query)) return [];
      const line = Math.max(0, matched);
      const value = lines[line] ?? '';
      const start = Math.max(0, value.toLowerCase().indexOf(query) - 45);
      const excerpt = value.slice(start, start + 240);
      return [{ id: file.id, title: file.title, line: line + 1, excerpt }];
    });
  }

  /** Locate evidence for an explicit Leader request without using a model. */
  public async locate(tenant: TenantId, phrase: string) {
    const terms = evidenceTerms(phrase);
    return terms.length === 0 ? [] : this.repository.evidence(tenant, terms);
  }
}
