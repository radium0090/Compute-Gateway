# 自研群聊接入 RAX AI Office Leader（v1）

当前接口用于**你自己的群聊后端**代发消息给 Leader，再把回复发回原线程。
这是同步的文字对话接口。它不会主动读取群聊记录，不会替你的服务发群消息，
也不能派发后台任务、读附件、执行工具或直接访问客户资料库。

[可导入 Postman 或 Swagger 的 OpenAPI 文件](office-leader-connector.openapi.yaml)

## 联调前需要什么

1. 选一个只放测试数据的群，给出该群的稳定内部 ID，例如
   `rax-integration-test`。同一个 v1 凭据只绑定一个已开通的 Office 和一个房间。
2. 由 RAX 管理侧启用对应房间；取得专用 Connector Key，保存在你自己的后端
   Secret Store 中。RAX 运行环境只配置 Key 的 SHA-256 哈希。不使用 OpenAI
   Key、Gateway 模型 Key、Console Cookie，也不把 Key 放进网页或发到聊天里。
3. 在 Connector 启用前，生产入口不会接收你的请求；请勿把 404 当做鉴权成功。
   自建联调可以使用[启用参数](office-leader-group-api.md#enable-a-room)。

## 第一次请求

下面只使用合成示例。`OFFICE_CONNECTOR_KEY` 从你的后端 Secret Store 取；
`OFFICE_BASE_URL` 指向已经启用此 Connector 的 HTTPS 产品主机。

```sh
curl --silent --show-error --max-time 30 \
  "$OFFICE_BASE_URL/hooks/office/leader/v1/messages" \
  -H "Authorization: Bearer $OFFICE_CONNECTOR_KEY" \
  -H 'Content-Type: application/json' \
  --data '{
    "room_id":"rax-integration-test",
    "event_id":"test-message-218",
    "thread_id":"pilot-thread-1",
    "mentioned":true,
    "message":"请把上一条约定整理成两条待办。",
    "history":[{"role":"member","text":"明天先确认交期，确认后再更新客户。"}]
  }'
```

HTTP 200 会返回下面这样的结构，正文因模型而异：

```json
{
  "thread_id": "pilot-thread-1",
  "reply_to": "test-message-218",
  "operation_id": "ea072e37-ad55-4ae4-90b6-34edf47e3722",
  "text": "1. 明天确认交期。\n2. 确认后更新客户。"
}
```

群聊后端负责发送回复。请先检查原线程仍可用，再按
`(room_id, reply_to)` 做防重，且不要把 Leader 的输出再次当成输入。
`event_id` 必须用原消息的稳定 ID，不能每次重试生成新 ID。

## 联调与上线边界

| HTTP | 怎么处理 |
| --- | --- |
| 200 | 用返回的 `thread_id` 和 `reply_to` 回帖一次。 |
| 204 | 未 @Leader；不回帖，不消耗模型额度。 |
| 400 | 请求格式或字段有误；检查 payload。 |
| 401 / 403 | 凭据、房间或试用权限不可用。不要尝试其他房间。 |
| 404 | Connector 尚未启用，或主机、路径不匹配。 |
| 409 | 同一事件已被接收。不要换 ID 强行重跑；先查你自己的发送记录。 |
| 413 | 请求体大于 28,000 字节。减少历史。 |
| 429 / 503 | 额度／速率受限，或服务暂不可用。已入账的失败可能消耗一次额度；V1 不支持查回丢失的同步回复。 |

三个 ID 限 `A–Z / a–z / 0–9 / : / _ / -`、1–128 字符；正文最多
2,000 字符。`history` 按时间顺序发送，最多 24 条，每条最多 2,000 字符，
只放当前成员有权读的相关消息；不必把全群聊天传给模型。RAX 会再按模型
预算裁剪。旧消息由你的后端在权限范围内检索后提供摘录。

建议依次测：一次 @ 得到回复、未 @ 返回 204、同一 ID 重发得到 409、
错房间被拒绝、两轮对话中引用允许的上下文。请不要用测试请求去读取
或操作未经授权的系统。
