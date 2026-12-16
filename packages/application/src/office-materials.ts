import type {
  OfficeMaterialLimits,
  OfficeMaterialRepository,
  OfficeMaterialSummary,
  TenantId,
} from '@rax-digital/domain';

export const officeTrialMaterialLimits: OfficeMaterialLimits = Object.freeze({
  maxBytes: 10 * 1024 * 1024,
  maxFiles: 25,
  maxFileBytes: 2 * 1024 * 1024,
});

const textExtensions = ['.txt', '.md', '.csv', '.tsv', '.json'] as const;

function hasControls(text: string): boolean {
  for (const character of text) {
    const code = character.charCodeAt(0);
    if (
      (code < 32 && code !== 9 && code !== 10 && code !== 13) ||
      (code >= 127 && code <= 159) ||
      (character.length === 1 && code >= 0xd800 && code <= 0xdfff)
    )
      return true;
  }
  return false;
}

export interface OfficeMaterialCitation {
  readonly id: string;
  readonly title: string;
  readonly line: number;
  readonly excerpt: string;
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
      extensions: textExtensions,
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
      title === '' ||
      title.length > 160 ||
      !textExtensions.some((extension) =>
        title.toLowerCase().endsWith(extension),
      ) ||
      project.length > 100 ||
      /[\t\r\n]/u.test(title + project) ||
      hasControls(title + project) ||
      content.trim() === ''
    )
      return { status: 'invalid' };
    const bytes = new TextEncoder().encode(content).byteLength;
    if (bytes > officeTrialMaterialLimits.maxFileBytes)
      return { status: 'too_large' };
    if (hasControls(content)) return { status: 'invalid' };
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
    if (query === '' || query.length > 120 || hasControls(query)) return [];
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
}
