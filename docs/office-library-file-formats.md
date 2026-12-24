# Office library binary files: delivery plan

The current library accepts only bounded UTF-8 files. Rich files should be
able to be **stored**, **previewed** and **parsed** independently. Never label
a stored file as searchable until parsing and indexing have actually succeeded.

| Format | Proposed initial treatment | Search references |
| --- | --- | --- |
| PDF | Extract text from text PDFs. Treat OCR for scanned PDFs as separate processing. | Page and excerpt |
| Word, Excel, PowerPoint | Start with `.docx`, `.xlsx`, `.pptx`; do not run macros, resolve remote links, or evaluate formulas. Reject legacy and macro-enabled documents initially. | Section, sheet and cell range, or slide |
| Images | Start with JPEG, PNG and WebP previews; explicitly enable OCR or vision for content search. | Image and extracted region if available |
| Video | Record the file or link only when storage policy allows it. **No parsing on free plans.** A paid plan may request bounded transcription or frame sampling after confirming cost. | Timestamp and clip reference |

Use private object storage for the original bytes and PostgreSQL for ownership,
actual type, size, versions, parser state and citations. Keep trial text
capacity separate from binary storage and parsing credits. Reserve bytes before
issuing a short-lived, scoped upload and recheck actual size/type before
publishing it. Set per-file and aggregate limits by plan. Do not expose
public bucket URLs or forward upload links to agents.

Run parsing outside the Gateway and outside the existing AI Office workload.
Cap expansion, pages, duration, CPU/memory and wall time, block network by
default, and reject encrypted/corrupted inputs safely. Untrusted extracted
content is not a prompt instruction. Video billing eligibility and spend must
be checked at admission and immediately before dispatch, not just in the UI.
Deleting a version revokes access, removes derived text/index data, and
cancels or fences in-flight parser writes.

Release in order: private versioned storage and quota; PDF/Office extraction
with real citations; image preview and opt-in OCR; separately metered paid
video. These capabilities are not implemented or available for customer
uploads yet. See [ADR 0018](adr/0018-opt-in-office-materials.md).
