# AI Office RAG component evaluation

Development preview, not a hosted feature. Reuse libraries for
chunking, document conversion, and similarity search. The Office owns
tenant/project access, the explicit indexing opt-in, usage limits, document
versions, deletion, and what passages may be sent to the Leader.

| Candidate | Fit for RAX AI Office |
| --- | --- |
| [Mastra RAG](https://mastra.ai/reference/rag/chunking-and-embedding) and [Mastra PgVector](https://mastra.ai/integrations/vectors/pg) | Considered. Its current RAG dependency tree includes an AWS Bedrock client, and keeping an extra vector-store schema would complicate delete and reindex consistency for this prototype. |
| [LangChain text splitter](https://docs.langchain.com/oss/javascript/integrations/splitters/recursive_text_splitter) and [pgvector Node client](https://github.com/pgvector/pgvector-node) | Chosen for the preview. Use the splitter directly, not an agent framework or its tracing API. pgvector computes similarity; the existing material and tenant tables own indexing scope and cascade deletion. |
| [Docling](https://github.com/docling-project/docling) | Candidate for PDF, Word, Excel, and [other document formats](https://docling-project.github.io/docling/usage/supported_formats/). Test in a bounded conversion worker, not in the HTTP request path. Benchmark PDFs with tables, scanned pages, and Japanese/Chinese text before enabling OCR on the shared VPS. |
| [RAGFlow](https://ragflow.io/docs) | Full self-hosted service. Its documented starting recommendation is 16 GB RAM, so it is not the default for a shared 4 GB VPS. |

## Development verification and next steps

1. Use the current UTF-8 formats with keyword search still available. For an
   explicitly opted-in test library, use the chosen parser/chunker, an approved
   embedding provider, and pgvector. Do not enable a local embedding model or
   install pgvector by default on the production host.
2. Keep Office as the source of truth. Supply tenant, project, source ID,
   version and passage coordinates on every vector. The server derives the
   scope from the session, not the user or the model; verify candidate source
   access and version before returning or passing any text to the Leader.
3. Prove that a Japanese or Chinese paraphrase retrieves the right passage,
   another tenant cannot retrieve it, and deletion or revocation removes the
   result immediately even if asynchronous index cleanup is still queued.
4. Add PDF and DOCX with page/section citations after parser memory and timeout
   tests; evaluate spreadsheet sheets and cells next. Count uploaded bytes
   separately from extraction/indexing work, and cap expanded output so
   compressed files, OCR, or malformed documents cannot saturate the VPS.

The default preview is extractive: it returns cited passages without giving
them to the Leader's chat model. For a development/test Console, opt in to
materials and set `RCG_OFFICE_SEMANTIC_ENABLED=true`. Configure a dedicated
[Embeddings API compatible endpoint](https://developers.openai.com/api/docs/api-reference/embeddings/create),
model, dimensions and test credential. Install the `vector` extension in the
local PostgreSQL database (visible to the app role); the default migrations
do not install it. Upload only synthetic content, then explicitly enable
meaning search per document. The Console shows the selected embedding host
and caps this trial to three sources, each up to 24 KiB. Keyword search stays
available without the extension. Semantic indexing does not consume chat
trial counters or implement paid Credits.

In the Leader's chat panel, **資料について聞く** (Ask about materials) uses the
same search endpoints and limits as the library. The default is keyword
lookup, which sends no text to an external model. With an indexed source,
users can explicitly select semantic lookup; the configured embedding host is
shown before submitting. Replies are cited excerpts, do not open an Office
task or include the task thread as context, and are not persisted or sent to
Telegram. Opening a citation rechecks access through the material-read route.

The separately enabled `RCG_OFFICE_GROUNDED_ANSWERS_ENABLED=true` mode requires
semantic search and the bounded Office trial model. It requires explicit
generation consent, sends only the question and up to three short excerpts,
does not enable tools, and reserves one standard trial attempt before calling
the answer model. The server rejects unknown source IDs and quotes that are not
present in their cited excerpts. It rechecks source access and trial status
before returning an answer. An admitted attempt may be consumed if the model
fails; replaying the same operation ID cannot call the answer model again.
Verified quotes are evidence, not a guarantee of factual entailment. Evaluate
the answer model against inconsistent, insufficient and adversarial source
documents before any hosted rollout.

For live-provider relevance, build the workspace and run:

```sh
node apps/gateway/dist/evaluation/office-rag-cli.js --live
```

The default is OpenAI `text-embedding-3-small` at 1,536 dimensions. For this
profile, set only `RCG_OFFICE_EMBEDDING_API_KEY` in the test process and clear
any explicit profile overrides. The Console and probe resolve the same
profile. A custom development profile needs its endpoint, model, actual
output dimensions, and dedicated key. The probe makes one batch request with
synthetic documents and questions: four Japanese/Chinese paraphrases must rank
the expected source first, and two unrelated questions must not pass the
retrieval threshold. The report contains fixture IDs and scores, not the
credential, endpoint response or customer data. This checks model relevance;
the database test separately verifies production-shaped SQL and tenant scope.
See the [local real-model evidence and release gates](ai-office-rag-review.md).

Run the database checks with `RCG_TEST_DATABASE_URL` (regular PostgreSQL) and
`RCG_TEST_PGVECTOR_DATABASE_URL` (disposable PostgreSQL with pgvector) using
`pnpm test:integration`. Opting out or deleting a material cascades to the
passage rows. Replacing the embedding model or dimensions hides old vectors
until the source is reindexed. Hosted content remains subject to the
[proposed materials ADR](adr/0018-opt-in-office-materials.md).

The pilot uses one embedding provider at a time. If the embedding request
times out, is rejected, or returns an unusable response, an explicit semantic
query returns tenant-scoped keyword matches with a degradation notice. A
generated-answer request falls back before claiming an attempt or calling
the answer model. Ordinary keyword search still runs locally; no alternate
provider or automatic reindex is attempted. Indexing fails on provider errors
and leaves the original material intact. A successful empty semantic result
is not a provider outage; database and access errors are not converted into
search results.
