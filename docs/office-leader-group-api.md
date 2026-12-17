# Office Leader: custom group chat connector

[中文联调手册与 curl 示例](office-leader-integration-zh.md)

This first connector addresses one Office tenant and one group. If the
conversation feature is enabled, the same bounded solo Leader answers in the
Console and through the connector. The existing Telegram workflow remains a
separate fixture-based flow. The connector cannot launch tools, send email,
access the file library or initiate a conversation.

## Enable a room

Enable `RCG_OFFICE_CONVERSATION_ENABLED` for an existing approved Office model.
Only the group chat integration's backend may hold the connector credential.
Generate 32 random bytes encoded as unpadded base64url, store the original in
the chat server's secret store, and configure the lowercase hexadecimal
SHA-256 of that encoded value as `RCG_OFFICE_GROUP_KEY_SHA256`. Bind it to
`RCG_OFFICE_GROUP_TENANT_ID` and `RCG_OFFICE_GROUP_ROOM_ID`. Until the binding
is configured, the group endpoint is not available. Never use a model API key,
customer Console cookie, or a browser as the connector.

Only send events for rooms that have enabled the integration and speakers
authorized to ask the Leader. The chat backend detects a mention of the
Leader or a direct reply to it. Never forward the Leader's own output as a
new request. Before enabling live rooms, disclose that the current message
and selected context are supplied to the configured model provider.

## Event and response

`POST /hooks/office/leader/v1/messages` on the HTTPS product host. Send
`Authorization: Bearer <connector-key>` and `Content-Type: application/json`.
IDs are ASCII, at most 128 characters (`A-Z`, `a-z`, `0-9`, `:`, `_`, `-`).
The chat service must use a stable, unique `event_id` per room.

```json
{
  "event_id": "message-218",
  "room_id": "orders",
  "thread_id": "follow-up",
  "mentioned": true,
  "message": "整理一下刚才约定的下一步。",
  "history": [
    { "role": "member", "text": "明天先确认交期，再更新客户。" }
  ]
}
```

Pass recent, relevant messages in chronological order, capped at 24 turns
and 2,000 characters per turn, including the current message's 2,000-character
limit. The request body must not exceed 28,000 bytes, and RAX further trims
history to the most recent context that fits its model budget. For older
context, let the chat backend find relevant messages under its room/thread
permissions and include only matching excerpts. The Connector never reads
chat history itself or requests additional access.

- `200`: the reply includes `text`, `thread_id`, `reply_to`, and an
  `operation_id`. The caller posts the text to the indicated thread once.
- `204`: not addressed to the Leader; no model call or charge.
- `401` / `403`: invalid credential, wrong room, or unavailable trial.
- `409`: the event already claimed an operation. Do not send a second
  model request with a new event ID to work around deduplication.
- `429` / `503`: limits reached or the model/Office is temporarily
  unavailable. A model failure after admission may consume one attempt.

The endpoint is synchronous, with a bounded model deadline. RAX stores only
an internal deduplication ID and allowance metadata, not the incoming text
or the answer. If the connection drops after admission, a replay cannot
reconstruct the answer; show that failure to the caller. The chat system
remains the source of truth for conversation history and outbound replies.
