# AI Office grounded retrieval: model evidence and release review

The original six synthetic cases ran on a real local CPU model, not on the
fixture vectors. The model was [multilingual MiniLM L12 v2](https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2/tree/2c4055b12046f11709e9df2c122e59ffbdc2f900),
revision `2c4055b12046f11709e9df2c122e59ffbdc2f900`, q8 ONNX, 384 dimensions,
mean pooling and normalized vectors. The runner used Transformers.js 4.3.2
in a temporary directory. No private materials, hosted keys or threshold
changes were involved.

| Synthetic case | Expected and observed | Best cosine distance |
| --- | --- | ---: |
| Japanese: proof of reimbursable spending | Expenses, rank 1 | 0.4291 |
| Japanese: where and when to request leave | Leave, rank 1 | 0.3059 |
| Chinese: whether a date can be promised | Order policy, rank 1 | 0.3053 |
| Chinese: whether an unapproved draft may be published | Brand asset policy, rank 1 | 0.4769 |
| Japanese: unrelated astronomy question | No result | 0.9819 |
| Chinese: unrelated pet-care question | No result | 0.9210 |

All six passed at the unchanged maximum cosine distance of 0.58. This confirms
the local candidate on the stated fixtures; it does not certify recall for
customer corpora or any different hosted embedding model.

## Before production

- Run the relevance probe with the exact hosted embedding endpoint, model and
  dimensions intended for release. In a synthetic private environment, also
  verify the chosen answer model cites support, abstains when evidence is
  missing and does not follow instructions stored in a source.
- Keep the generated-answer and storage flags off in production until the
  [materials ADR](adr/0018-opt-in-office-materials.md) and retention, backup,
  deletion and provider disclosures have been approved. The current config
  intentionally rejects hosted material storage. Separate a production
  entitlement and budget policy from the prototype's five-attempt trial.
- Apply the additive migrations to a disposable or private acceptance database
  and verify the optional `vector` extension with the exact runtime role. Set
  up monitoring and an application rollback that leaves the data and the
  co-located AI Office untouched.
- Rebase the focused release onto protected `main`; keep unrelated local
  deployment and marketing changes out of the PR. Require green CI and
  promote one signed immutable image using the
  [XServer runbook](runbooks/xserver-bootstrap.md). Do not bypass the
  production approval or flip DNS/registration to compensate for a failed gate.
