import { describe, expect, it, vi } from 'vitest';

import {
  tenantId,
  type OfficeMaterial,
  type OfficeMaterialRepository,
} from '@rax-digital/domain';

import {
  OfficeMaterialsService,
  officeTrialMaterialLimits,
} from './office-materials.js';

const owner = tenantId('00000000-0000-4000-8000-000000000001');
const createdAt = new Date('2026-12-16T00:00:00Z');
const id = '00000000-0000-4000-8000-000000000002';

function fixture() {
  const add = vi.fn<OfficeMaterialRepository['add']>(() =>
    Promise.resolve('saved'),
  );
  const match = vi.fn<OfficeMaterialRepository['match']>(() =>
    Promise.resolve([]),
  );
  const evidence = vi.fn<OfficeMaterialRepository['evidence']>(() =>
    Promise.resolve([]),
  );
  const list = vi.fn<OfficeMaterialRepository['list']>(() =>
    Promise.resolve([]),
  );
  const service = new OfficeMaterialsService(
    {
      add,
      list,
      match,
      evidence,
      find: () => Promise.resolve(null),
      remove: () => Promise.resolve(false),
    },
    () => id,
    () => createdAt,
  );
  return { add, evidence, match, list, service };
}

describe('Office materials', () => {
  it('counts UTF-8 bytes and delegates the free total cap atomically', async () => {
    const { add, list, service } = fixture();
    const input = {
      title: ' 案内.txt ',
      project: '営業',
      content: '納期\n予定',
    };
    const result = await service.upload(owner, input);
    const file = {
      title: '案内.txt',
      project: '営業',
      bytes: 13,
      id,
      createdAt,
    };
    expect(result).toEqual({ status: 'saved', file });
    expect(add).toHaveBeenCalledWith(
      owner,
      { ...file, content: input.content },
      {
        maxBytes: 10_485_760,
        maxFiles: 25,
        maxFileBytes: 2_097_152,
      },
    );
    list.mockResolvedValue([file]);
    expect(await service.list(owner)).toMatchObject({
      usedBytes: 13,
      files: [file],
    });
    add.mockResolvedValue('full');
    expect(await service.upload(owner, input)).toEqual({ status: 'full' });
  });

  it('rejects oversized byte counts and malformed text without writing', async () => {
    const { add, service } = fixture();
    const invalid = '\u0000';
    for (const content of ['', '   ', `a${invalid}b`, '\ud800']) {
      expect(await service.upload(owner, { title: 'a.txt', content })).toEqual({
        status: 'invalid',
      });
    }
    const content = '漢'.repeat(
      Math.ceil((officeTrialMaterialLimits.maxFileBytes + 1) / 3),
    );
    expect(
      await service.upload(owner, { title: 'large.txt', content }),
    ).toEqual({ status: 'too_large' });
    expect(add).not.toHaveBeenCalled();
  });

  it.each(['csv', 'tsv', 'json'])(
    'accepts .%s as UTF-8 text and advertises the format',
    async (extension) => {
      const { add, service } = fixture();
      const title = `製品.${extension.toUpperCase()}`;
      expect(
        await service.upload(owner, { title, content: '製品と価格' }),
      ).toMatchObject({ status: 'saved' });
      expect(add).toHaveBeenCalledOnce();
      expect((await service.list(owner)).extensions).toContain(`.${extension}`);
    },
  );

  it('does not treat PDF or HTML as a supported plain-text format', async () => {
    const { add, service } = fixture();
    for (const title of ['report.pdf', 'welcome.html', '商品.csv.exe'])
      expect(
        await service.upload(owner, { title, content: 'not parsed' }),
      ).toEqual({ status: 'invalid' });
    expect(add).not.toHaveBeenCalled();
  });

  it('returns a source line and an excerpt, without treating Markdown as instructions', async () => {
    const { match, service } = fixture();
    const source: OfficeMaterial = {
      id,
      title: '案内.md',
      project: '制作',
      createdAt,
      bytes: 120,
      content: '# Plan\r\n準備中\r\n納期は確認して連絡します。\n完了',
    };
    match.mockResolvedValue([source]);
    expect(await service.search(owner, ' 納期 ')).toEqual([
      { id, title: '案内.md', line: 3, excerpt: '納期は確認して連絡します。' },
    ]);
    expect(match).toHaveBeenCalledWith(owner, '納期');
    expect(await service.search(owner, ' ')).toEqual([]);
  });

  it.each([
    ['保証期間はどれくらいですか？', ['保証', '期間']],
    ['外地客户怎么申请退货？', ['退货', '申请']],
    ['What is the return policy?', ['return', 'policy']],
  ])(
    'looks for evidence for %s within the requesting tenant',
    async (phrase, terms) => {
      const { evidence, match, service } = fixture();
      const result = {
        id,
        title: '規約.md',
        project: '営業',
        line: 3,
        excerpt: 'Original excerpt',
      };
      evidence.mockResolvedValue([result]);
      expect(await service.locate(owner, phrase)).toEqual([result]);
      expect(evidence).toHaveBeenCalledWith(
        owner,
        expect.arrayContaining(terms),
      );
      const keywords = evidence.mock.calls[0]?.[1] ?? [];
      expect(keywords[0]).toBe(phrase.toLowerCase());
      expect(keywords.length).toBeLessThanOrEqual(5);
      expect(new Set(keywords).size).toBe(keywords.length);
      expect(keywords).not.toContain('どれ');
      expect(keywords).not.toContain('怎么');
      expect(match).not.toHaveBeenCalled();
    },
  );

  it('does not scan documents for blank, filler-only or invalid phrases', async () => {
    const { evidence, service } = fixture();
    for (const phrase of [
      ' ',
      '请问？',
      'about',
      '￥！？',
      '納期\u0000',
      'あ'.repeat(121),
    ]) {
      expect(await service.locate(owner, phrase)).toEqual([]);
    }
    expect(evidence).not.toHaveBeenCalled();
  });
});
