import type {
  OfficeMaterialRepository,
  OfficePassage,
  OfficeSemanticIndex,
  TenantId,
} from '@rax-digital/domain';

export const officeSemanticPreviewLimits = Object.freeze({
  bytes: 24 * 1024,
  files: 3,
  passages: 48,
});

/** Marks an embedding failure without reclassifying database or permission errors. */
export class OfficeEmbeddingUnavailable extends Error {
  public constructor(
    public readonly reason:
      | 'connection'
      | 'rate_limit'
      | 'provider_rejected'
      | 'provider_unavailable'
      | 'invalid_response',
    message = 'Office embeddings are unavailable',
  ) {
    super(message);
    this.name = 'OfficeEmbeddingUnavailable';
  }
}

interface EmbeddingPort {
  embed(inputs: readonly string[]): Promise<readonly (readonly number[])[]>;
  readonly dimensions: number;
  readonly profile: string;
  readonly host: string;
}

/** The caller supplies an authenticated tenant. This service never creates an index implicitly. */
export class OfficeSemanticService {
  public constructor(
    private readonly materials: Pick<OfficeMaterialRepository, 'find'>,
    private readonly index: OfficeSemanticIndex,
    private readonly embeddings: EmbeddingPort,
    private readonly split: (text: string) => Promise<readonly OfficePassage[]>,
    private readonly id: () => string,
  ) {}

  public async status(tenant: TenantId) {
    const available = await this.index.ready();
    return {
      available,
      host: this.embeddings.host,
      limits: officeSemanticPreviewLimits,
      files: available
        ? await this.index.indexed(tenant, this.embeddings.profile)
        : [],
      enabled: await this.index.enabled(tenant),
    };
  }

  public async indexDocument(tenant: TenantId, id: string) {
    const file = await this.materials.find(tenant, id);
    if (file === null) return 'missing';
    if (file.bytes > officeSemanticPreviewLimits.bytes) return 'too_large';
    if (!(await this.index.ready())) return 'unavailable';
    const passages = await this.split(file.content);
    if (
      passages.length === 0 ||
      passages.length > officeSemanticPreviewLimits.passages
    )
      return 'too_large';

    const intent = this.id();
    const reserved = await this.index.reserve({
      tenant,
      id,
      intent,
      profile: this.embeddings.profile,
      maximumFiles: officeSemanticPreviewLimits.files,
    });
    if (reserved !== 'reserved') return reserved;

    try {
      const vectors = await this.embed(passages.map((passage) => passage.text));
      const indexed = await this.index.finish({
        tenant,
        id,
        intent,
        passages: passages.map((passage, position) => ({
          ...passage,
          embedding: vectors[position] ?? [],
        })),
      });
      if (!indexed) await this.index.abandon(tenant, id, intent);
      return indexed ? 'indexed' : 'revoked';
    } catch (error) {
      await this.index.abandon(tenant, id, intent);
      throw error;
    }
  }

  public remove(tenant: TenantId, id: string) {
    return this.index.remove(tenant, id);
  }

  public async citationsCurrent(tenant: TenantId, ids: readonly string[]) {
    const indexed = new Set(
      await this.index.indexed(tenant, this.embeddings.profile),
    );
    return ids.length > 0 && ids.every((id) => indexed.has(id));
  }

  public async ask(tenant: TenantId, question: string) {
    const input = question.trim();
    if (input === '' || input.length > 120 || !(await this.index.ready()))
      return [];
    // No question leaves the Office until the tenant has opted in at least one live source.
    const sources = await this.index.indexed(tenant, this.embeddings.profile);
    if (sources.length === 0) return [];
    const [embedding] = await this.embed([input]);
    return embedding === undefined
      ? []
      : this.index.search(tenant, this.embeddings.profile, embedding);
  }

  private async embed(inputs: readonly string[]) {
    const vectors = await this.embeddings.embed(inputs);
    if (
      vectors.length !== inputs.length ||
      vectors.some(
        (vector) =>
          vector.length !== this.embeddings.dimensions ||
          vector.some((value) => !Number.isFinite(Math.fround(value))) ||
          !vector.some((value) => Math.fround(value) !== 0),
      )
    )
      throw new OfficeEmbeddingUnavailable(
        'invalid_response',
        'Invalid Office embeddings response',
      );
    return vectors.map((vector) => {
      // Store normalized float vectors: extreme but finite provider values
      // otherwise risk underflow/overflow in the database's similarity math.
      const length = Math.hypot(...vector);
      return vector.map((value) => value / length);
    });
  }
}
