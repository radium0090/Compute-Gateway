import { describe, expect, it, vi } from 'vitest';
import {
  tenantId,
  type OfficeMaterial,
  type OfficeSemanticIndex,
} from '@rax-digital/domain';

import { OfficeSemanticService } from './office-semantic.js';

const tenant = tenantId('00000000-0000-4000-8000-000000000001');
const other = tenantId('00000000-0000-4000-8000-000000000002');
const file: OfficeMaterial = {
  id: '00000000-0000-4000-8000-000000000003',
  title: '出張.txt',
  project: '',
  bytes: 102,
  createdAt: new Date(0),
  content: '立替精算は領収書を提出してください。',
};

function fixture() {
  const reserve = vi.fn<OfficeSemanticIndex['reserve']>(() =>
    Promise.resolve('reserved'),
  );
  const finish = vi.fn<OfficeSemanticIndex['finish']>(() =>
    Promise.resolve(true),
  );
  const abandon = vi.fn<OfficeSemanticIndex['abandon']>(() =>
    Promise.resolve(),
  );
  const ready = vi.fn(() => Promise.resolve(true));
  const indexed = vi.fn<OfficeSemanticIndex['indexed']>((actor) =>
    Promise.resolve(actor === tenant ? [file.id] : []),
  );
  const search = vi.fn<OfficeSemanticIndex['search']>(() =>
    Promise.resolve([
      { id: file.id, title: file.title, line: 1, excerpt: file.content },
    ]),
  );
  const embed = vi.fn<
    (texts: readonly string[]) => Promise<readonly number[][]>
  >(() => Promise.resolve([[1, 0]]));
  const service = new OfficeSemanticService(
    {
      find: (actor, id) =>
        Promise.resolve(actor === tenant && id === file.id ? file : null),
    },
    {
      ready,
      indexed,
      reserve,
      finish,
      abandon,
      search,
      enabled: () => Promise.resolve([]),
      remove: () => Promise.resolve(false),
    },
    {
      embed,
      profile: 'fake-profile',
      dimensions: 2,
      host: 'embeddings.example.test',
    },
    (text) => Promise.resolve([{ line: 1, text }]),
    () => 'test-intent',
  );
  return { service, embed, search, reserve, finish, abandon, ready };
}

describe('opt-in Office semantic retrieval', () => {
  it('does not send another tenant’s material or question to embeddings', async () => {
    const { service, embed, reserve } = fixture();
    expect(await service.indexDocument(other, file.id)).toBe('missing');
    expect(await service.ask(other, '証拠になるものは必要？')).toEqual([]);
    expect(reserve).not.toHaveBeenCalled();
    expect(embed).not.toHaveBeenCalled();
  });

  it('associates a paraphrase with the tenant, index version and source citation', async () => {
    const { service, embed, search, reserve } = fixture();
    expect(await service.indexDocument(tenant, file.id)).toBe('indexed');
    expect(reserve).toHaveBeenCalledWith(
      expect.objectContaining({ tenant, id: file.id, maximumFiles: 3 }),
    );
    expect(embed).toHaveBeenNthCalledWith(1, [file.content]);
    expect(await service.ask(tenant, '証拠になるものは必要？')).toEqual([
      { id: file.id, title: file.title, line: 1, excerpt: file.content },
    ]);
    expect(search).toHaveBeenCalledWith(tenant, 'fake-profile', [1, 0]);
  });

  it('does not index when unavailable or when reservation fails', async () => {
    const { service, embed, ready, reserve } = fixture();
    ready.mockResolvedValueOnce(false);
    expect(await service.indexDocument(tenant, file.id)).toBe('unavailable');
    reserve.mockResolvedValueOnce('full');
    expect(await service.indexDocument(tenant, file.id)).toBe('full');
    expect(embed).not.toHaveBeenCalled();
  });

  it('clears a failed reservation and cannot restore an index after revocation', async () => {
    const { service, embed, abandon, finish } = fixture();
    embed.mockResolvedValueOnce([[Number.NaN, 0]]);
    await expect(service.indexDocument(tenant, file.id)).rejects.toThrow(
      'Invalid Office embeddings',
    );
    expect(abandon).toHaveBeenCalledWith(tenant, file.id, 'test-intent');
    expect(finish).not.toHaveBeenCalled();
    finish.mockResolvedValueOnce(false);
    expect(await service.indexDocument(tenant, file.id)).toBe('revoked');
  });
});
