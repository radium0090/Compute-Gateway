# RAX AI Office product UX acceptance

This is the acceptance target for the next product iteration, not a list of
shipped features. The [pilot scope](ai-office-pilot.md) remains distinct. This
target does not amend the [customer Console ADR](adr/0016-hosted-customer-accounts-and-console.md)
or the [Gateway content retention ADR](adr/0009-no-content-persistence-by-default.md).

## Website: understand the product before signing up

- The landing page shows several animated pixel offices with different kinds
  of work, such as research, software development, and creative production.
  Mark the scene as an example; never present scripted activity as live customer
  work. Offer pause and a readable reduced-motion view.
- Show a short walkthrough of assigning work to a Leader, watching it progress,
  and receiving a result. Make the trial action easy to find on a phone and
  describe the actual registration, approval, and quota conditions before signup.

## Console: create an office, then ask it to do something

After account activation, the default path is: choose a template, review the
preset team, and give the Leader a task. Uploading materials, configuring an
integration, or choosing a model is not required to reach the first task.
Presets should cover operations, software, and creative production. Let users
rename and adjust the team later without losing tasks or materials.

- **Office:** show the user's own animated team and a Leader chat in the main
  view. Animate real status changes and label them in text. Opening a status
  shows the assignment, progress, result, or what is waiting for approval.
  Refreshing the page or switching devices must not restart the work.
- **Materials:** users add files, link them to a project, and see which roles
  can read them. Show versions, uploads in progress, failures, and space used
  versus the plan limit. Expose sensible project and material fields without
  asking users to define an ontology.
- **Settings and usage:** put Telegram, tool permissions, and model preferences
  here. Start with automatic model selection and no connected tools. Show
  remaining credits separately from storage, and show why a task is paused
  or what the user can do when a limit is reached.

## Materials: semantic search is part of the release

The local-only library preview has a 10 MiB total cap, 25 files, and 2 MiB per
file. See the [proposed materials ADR](adr/0018-opt-in-office-materials.md)
for the boundary between this prototype and hosted storage. The opt-in
development semantic mode returns cited passages; it does not yet give uploaded
content to the Leader's chat model.
The same lookup is available from the Leader's chat panel, separated from
task dispatch. In the preview, users see source excerpts and can open the
original at its cited line; generated answers are not enabled.

Keep structured browsing and keyword search available by default. Let users
with the entitlement turn on **Search by meaning** for an eligible library from
the Console. Users should not need to configure pgvector, provider credentials,
or an embedding model. Before indexing, show any credit impact and explain
how the content is processed. Show progress and failed files, and keep browsing
available while indexing. Results must respect tenant, project, version, and
role access, and show the supporting file and passage. Disabling semantic
search or deleting a source must remove affected results from retrieval.
Storage, processing, and deletion rules for opted-in Office materials need a
separate design review; they do not authorize storing Gateway requests or
responses.

## Release checks with first-time users

Run on desktop and phone with a non-admin test account and no terminal, API
keys, or staff guidance. Record time from first Console sign-in after approval
to task submission and to the first result; report email and approval delays
separately. Check keyboard navigation, readable status and error messages, and
a visible next action in empty or blocked states.

Use the same Office UI and task model to verify these distinct journeys:

1. Upload a document, ask a question that uses different wording from the
   source, and receive an answer with a link to the supporting passage. Verify
   structured browsing still works without semantic search.
2. Connect a test repository with limited access, ask the team to fix a small
   bug, and review the changes and test result. No automatic merge.
3. Give a creative team a brief, request one change to an image or short video,
   and retrieve the resulting asset. During a long-running job, leave the page
   and return to the same job and its current status.

For each journey, verify that the Office animation agrees with the task status
and that the result and usage are discoverable without switching to admin mode.
