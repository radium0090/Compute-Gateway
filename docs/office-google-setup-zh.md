# AI Office：准备 Gmail 测试用 OAuth 客户端

这是让用户授权 AI Office 读取指定邮箱的客户端，不是 Gemini API Key，也不负责登录 Console。先用独立的测试项目和没有客户资料的测试邮箱。创建凭据不是启用生产功能。

1. 在 [Google Cloud](https://console.cloud.google.com/projectcreate) 新建项目，例如 `RAX AI Office Gmail Test`。切换到这个项目，到 [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) 点 Enable。
2. 打开 [Google Auth Platform](https://console.cloud.google.com/auth/overview)，首次使用点 Get started。应用名填 `RAX AI Office`，支持邮箱选择可收信的账号，Audience 选 External，联系信息填维护者邮箱。阅读并接受适用条款后创建。保持 Testing，不要发布。
3. 在 [Audience](https://console.cloud.google.com/auth/audience) → Test users → Add users 添加实际要连接的 Google 账号。它不必和登录 Console 的邮箱相同。
4. 在 [Data Access](https://console.cloud.google.com/auth/scopes) → Add or remove scopes 仅选择 `https://www.googleapis.com/auth/gmail.readonly`，更新并保存。不申请写入、发送或完整邮箱控制权。此权限本身允许读取邮件内容，当前实现仅手动预览少量邮件头、按单独授权检查匹配标识，不把邮件交给模型。
5. 在 [Clients](https://console.cloud.google.com/auth/clients) → Create client → Web application，名称可用 `RAX AI Office Gmail Web Test`。本功能为固定规则和手动搜索的服务端 REST 客户端，不配置 JavaScript origins。若未来接入 AI Agent 直接操作 Workspace，另行创建和审核合适的客户端。Authorized redirect URIs 填入下面一行，必须与部署的 Console origin 和回调路径完全一致，末尾不加斜线。

```text
https://gateway.rax-digital.com/console/api/office/gmail/callback
```

创建后立即把 Client ID 和 Client Secret 存入密码管理器。如果下载了 JSON，将其视为密钥文件，不要上传到聊天、工单、GitHub 或资料库。不要提供 Gmail 密码、验证码或 OAuth 回调完整地址中的临时参数。

服务端使用 `RCG_OFFICE_GMAIL_CLIENT_ID`、`RCG_OFFICE_GMAIL_CLIENT_SECRET` 和独立生成的 `RCG_OFFICE_GMAIL_KEY`。最后一项不是 Google 下发的密钥。按[运行说明](office-gmail.md)先验证授权和撤销，再单独测试提醒；未完成审核前不面向公众启用。

**测试限制**：External + Testing 下，本权限的刷新令牌会在 7 天后过期，需要重新授权。28 天提醒上限不等于授权有效期。正式公开前需按受限权限要求评估验证与安全评估，另用生产项目。

官方参考：[同意页面](https://developers.google.com/workspace/guides/configure-oauth-consent)、[Web 客户端](https://developers.google.com/workspace/guides/create-credentials)、[密钥保存](https://support.google.com/cloud/answer/15549257?hl=en-GB)、[令牌有效期](https://developers.google.com/identity/protocols/oauth2)、[Gmail 权限](https://developers.google.com/workspace/gmail/api/auth/scopes)、[Gmail 更新说明](https://developers.google.com/workspace/gmail/release-notes)。
