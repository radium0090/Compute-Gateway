// Only product UI literals are localized, never customer messages or document text.
const labels = new Map([
  [
    'リーダーとの会話を続ける',
    ['接着和 Leader 聊', 'Continue with your Leader'],
  ],
  [
    '共有中です。停止しても保存済みの会話は残ります。',
    [
      '已共享。停止共享不会删除已保存的记录。',
      'Sharing is on. Stopping does not delete saved history.',
    ],
  ],
  [
    '本人確認のため、このアカウントで Telegram を再連携してください。',
    [
      '请用当前账号重新绑定 Telegram，确认私聊归属。',
      'Relink Telegram with this account to confirm ownership.',
    ],
  ],
  [
    '先に「会話履歴」で保存を有効にしてください。',
    ['请先在“聊天记录”中开启保存。', 'Enable saving in Chat history first.'],
  ],
  [
    '直近3往復までを参照し、個人チャットの新しい会話を履歴に保存します。',
    [
      '使用最近 3 轮对话作为上下文，新私聊也会保存到聊天记录。',
      'Use up to three recent exchanges and save new private messages and replies to history.',
    ],
  ],
  ['共有を停止', ['停止共享', 'Stop sharing']],
  ['会話を共有', ['共享对话', 'Share conversation']],
  [
    '今後の Telegram 個人チャットを回答モデルへ送り、会話履歴に保存します。直近3往復の内容が Telegram の回答に含まれる場合があります。共有しますか？',
    [
      '新的 Telegram 私聊会发送给回答模型并保存到历史。最近 3 轮对话的内容可能出现在 Telegram 回复里。确认共享？',
      'New private Telegram messages go to the model and are saved with replies. Telegram replies may include the last three exchanges. Share?',
    ],
  ],
  [
    '共有設定を変更できませんでした。再読み込みしてください。',
    [
      '无法更改共享设置，请刷新后重试。',
      'Could not update sharing. Reload and try again.',
    ],
  ],
  [
    'Telegram でメール確認の通知',
    ['Telegram 邮件提醒', 'Email alerts via Telegram'],
  ],
  [
    '初回の確認日時（現地時間）',
    ['首次检查时间（本地时间）', 'First check (local time)'],
  ],
  [
    '検索条件を暗号化して保存します。24時間または168時間ごとに1回分の利用枠を消費し、最長28日間、試用期限まで確認します。上位5件に変化があり該当メールがあるときだけ、内容を含まない通知を送ります。',
    [
      '搜索条件加密保存。每 24 或 168 小时检查一次，每次消耗 1 次额度，最长 28 天且不超过试用期。仅当前 5 条匹配结果发生变化且有匹配邮件时提醒，不附带邮件内容。',
      'The filter is encrypted. Each check costs one use every 24 or 168 hours, for up to 28 days or until trial expiry. A generic alert is sent only if the first five matches change and at least one remains.',
    ],
  ],
  [
    'この条件で通知を開始',
    ['按此条件开启提醒', 'Start alerts with this filter'],
  ],
  ['検索条件を表示', ['查看搜索条件', 'Show filter']],
  ['通知を停止', ['停止提醒', 'Stop alerts']],
  ['該当なし', ['无匹配', 'No matches']],
  ['変化なし', ['无变化', 'No change']],
  ['通知済み', ['已通知', 'Alert sent']],
  ['結果未確認', ['结果未确认', 'Unconfirmed']],
  ['検索失敗・停止中', ['查询失败，已停止', 'Stopped: search failed']],
  ['停止中', ['已停止', 'Stopped']],
  ['利用枠不足・停止中', ['额度不足，已停止', 'Stopped: quota exhausted']],
  [
    '上で検索を試してから日時を指定してください。',
    [
      '先在上方试查邮件，再选择检查时间。',
      'Preview a search above before choosing the time.',
    ],
  ],
  [
    '本人確認のため、Telegram をこのアカウントで連携し直してください。',
    [
      '请使用此账号绑定或重新绑定 Telegram，确认私聊归属。',
      'Link or reconnect Telegram with this account to verify ownership.',
    ],
  ],
  ['前回', ['上次', 'Last check']],
  ['次回の予定なし', ['无后续检查', 'No further checks']],
  ['終了期限', ['截止', 'Expires']],
  [
    '検索条件を保存し、Telegram 通知を開始しますか？',
    [
      '保存搜索条件并开启 Telegram 提醒？',
      'Save this search and start Telegram alerts?',
    ],
  ],
  [
    '保存できません。初回日時・試用期限・連携状態を確認し、再読み込みしてください。',
    [
      '无法保存，请核对首次时间、试用期限和绑定状态后刷新。',
      'Could not save. Check the first run, trial expiry and connections, then reload.',
    ],
  ],
  [
    '通知を停止し、保存した検索条件を削除しますか？',
    [
      '停止提醒并删除已保存的搜索条件？',
      'Stop alerts and delete the saved filter?',
    ],
  ],
  [
    '確認日時を指定してください。',
    ['请选择检查时间。', 'Choose a time to check.'],
  ],
  ['繰り返し', ['重复', 'Repeat']],
  [
    'Google の読み取り専用権限を使用します。検索時のみ最大5件の差出人・件名・日付を表示します。本文の取得、AIへの送信、メール送信は行いません。',
    [
      '申请 Google 只读权限。仅在你搜索时显示最多 5 封邮件的发件人、主题和日期。不获取正文，不发送给 AI，也不会发邮件。',
      'Google read-only access. Search shows the sender, subject and date of up to five messages. No bodies, AI processing or sending.',
    ],
  ],
  ['Google で連携', ['使用 Google 连接', 'Connect with Google']],
  ['Gmail の検索条件', ['Gmail 搜索条件', 'Gmail search query']],
  ['検索を試す', ['试查邮件', 'Preview matches']],
  ['表示を消す', ['清除预览', 'Clear preview']],
  ['連携を解除', ['断开连接', 'Disconnect']],
  ['連携済み・読み取り専用', ['已连接 · 只读', 'Connected · Read only']],
  ['試用期間が終了しました。', ['试用已结束。', 'Trial ended.']],
  [
    '連携できませんでした。もう一度お試しください。',
    ['连接失败，请重试。', 'Could not connect. Try again.'],
  ],
  [
    '連携状態を確認できません。再読み込みしてください。',
    [
      '无法确认连接状态，请刷新。',
      'Could not confirm connection status. Reload this page.',
    ],
  ],
  [
    '読み取り専用で連携し、解除まで認証情報を暗号化して保存しますか？',
    [
      '允许只读访问，并加密保存授权凭据直至你断开连接吗？',
      'Allow read-only access and store the encrypted credential until you disconnect?',
    ],
  ],
  ['Gmail の連携を解除しますか？', ['断开 Gmail 连接？', 'Disconnect Gmail?']],
  [
    'ローカルの連携は解除されました。Google アカウントでもアクセス権をご確認ください。',
    [
      '已在本地断开，请同时检查 Google 账号的访问权限。',
      'Disconnected locally. Check permissions in your Google Account too.',
    ],
  ],
  ['検索中…', ['搜索中…', 'Searching…']],
  ['検索結果（最大5件）', ['搜索结果（最多 5 封）', 'Results (up to five)']],
  [
    '該当するメールはありません。',
    ['没有匹配的邮件。', 'No matching messages.'],
  ],
  [
    '検索できません。検索条件や連携状態をご確認ください。',
    [
      '搜索失败，请检查搜索条件和连接状态。',
      'Search failed. Check the query and connection.',
    ],
  ],
  ['繰り返しの作業', ['循环任务', 'Recurring tasks']],
  [
    '作業ページで毎日・毎週の指示を登録、停止できます。',
    [
      '在任务页添加或停止每日、每周任务。',
      'Add or stop daily and weekly instructions in Tasks.',
    ],
  ],
  ['初回 → 最終回', ['首次 → 最后一次', 'First → last run']],
  [
    '利用期限までに2回実行できません。開始日時や頻度を変更してください。',
    [
      '到期前无法执行两次，请调整开始时间或频率。',
      'Two runs won’t fit before expiry. Change the start or frequency.',
    ],
  ],
  ['実行できる回数', ['可设置次数', 'Allowed runs']],
  [
    '登録内容が一致しません。作業一覧を確認してください。',
    [
      '与已登记的任务不一致，请核对任务列表。',
      'The saved instructions differ. Check your task list.',
    ],
  ],
  ['次回', ['下次执行', 'Next run']],
  ['繰り返しを追加', ['添加循环任务', 'Add recurring task']],
  ['毎回の指示', ['每次执行的指令', 'Instructions for each run']],
  ['頻度', ['频率', 'Frequency']],
  ['毎日', ['每天', 'Daily']],
  ['毎週', ['每周', 'Weekly']],
  ['実行回数', ['执行次数', 'Runs']],
  [
    '固定のUTC時刻で実行します。夏時間の切り替えで現地時刻が変わります。本文のみを処理し、メールや外部ツールは使いません。',
    [
      '按固定 UTC 时间执行，夏令时切换会改变本地时间。仅处理文本，不访问邮箱或外部工具。',
      'Fixed UTC time; local times shift with daylight saving. Text only, no mailbox or external tools.',
    ],
  ],
  [
    '終了まで指示を暗号化して保管し、毎回1回分の利用枠を使うことに同意します。',
    [
      '同意加密保存指令至循环结束，每次任务入队使用 1 次额度。',
      'Store encrypted instructions until the series ends and use one request per admitted run.',
    ],
  ],
  ['繰り返しを登録', ['确认创建循环任务', 'Create recurring task']],
  [
    '更新できません。作業一覧を再確認してください。',
    [
      '未能确认更新，请重新查看任务列表。',
      'Update not confirmed. Check the task list again.',
    ],
  ],
  ['全回受付済み', ['已全部入队', 'All runs admitted']],
  [
    '権限・期限・利用枠などにより停止',
    [
      '已停止，请检查授权、期限和额度',
      'Stopped. Check access, expiry and quota.',
    ],
  ],
  ['残り回数', ['剩余次数', 'Runs left']],
  ['繰り返しを停止', ['停止循环', 'Stop repeating']],
  [
    '次回以降を停止しますか？受付済みの作業は別途中止してください。',
    [
      '停止后续执行？已入队的任务需另外取消。',
      'Stop future runs? Cancel already admitted tasks separately.',
    ],
  ],
  [
    '初回は次の1周期以内、最終回は利用期限の1分前までに設定してください。',
    [
      '首次执行须在下个周期内，最后一次须在试用到期前 1 分钟以上。',
      'Start within one interval and finish more than a minute before trial expiry.',
    ],
  ],
  ['登録しました。', ['已添加。', 'Added.']],
  ['資料庫を開く', ['打开资料库', 'Open library']],
  ['履歴と固定の管理', ['管理记录与固定消息', 'Manage history and pins']],
  ['作業と予約を確認', ['查看任务和预约', 'View tasks and schedules']],
  [
    '保存は選択制です。保存した会話から最大3件を固定できます。',
    [
      '自行选择是否保存。已保存的对话最多可固定 3 条。',
      'Saving is optional. Pin up to three saved messages.',
    ],
  ],
  ['日時指定', ['预约执行', 'Scheduling']],
  [
    '会話欄の作業オプションで、24時間以内に1回だけ予約できます。',
    [
      '在聊天框的任务选项中，可预约在 24 小时内执行一次。',
      'In chat, use task options to schedule a single run within 24 hours.',
    ],
  ],
  [
    '受信トレイの検索には別途連携が必要です。返信案の作成には連携不要です。',
    [
      '搜索收件箱需要单独授权。起草邮件回复无需绑定邮箱。',
      'Inbox search requires a separate connection. Drafting a reply does not.',
    ],
  ],
  ['メール返信案', ['邮件草稿', 'Draft reply']],
  [
    'UTF-8 テキスト 1 件（最大 {size} KiB）。送信すると回答モデルに渡され、資料庫には保存されません。',
    [
      '一个 UTF-8 文本附件（最多 {size} KiB）。发送后交给模型处理，不保存到资料库。',
      'One UTF-8 text file (up to {size} KiB). Sent to the model, not stored in the library.',
    ],
  ],
  ['メールの返信案を作成', ['起草邮件回复', 'Draft an email reply']],
  ['メール本文', ['邮件正文', 'Email text']],
  ['キャンセル', ['取消', 'Cancel']],
  ['チャットに追加', ['添加到对话', 'Add to chat']],
  [
    'Outlook、Yahoo!メール、会社メールなどの本文を貼り付けてください。機密情報は除いてください。',
    [
      '粘贴 Outlook、Yahoo 或企业邮箱等的邮件正文。请先去掉敏感信息。',
      'Paste the email text from Outlook, Yahoo, work email or any other inbox. Remove sensitive information first.',
    ],
  ],
  [
    'チャットで送ると本文と指示が AI に渡ります。会話履歴には保存されず、メールも送信されません。',
    [
      '在聊天框点击发送后，正文和指令才会交给 AI。本轮不存入聊天历史，也不会发出邮件。',
      'Sending in chat shares the text and instructions with AI. This exchange is excluded from chat history. No email is sent.',
    ],
  ],
  [
    '容量を超えています。必要な部分だけ貼り付けてください。',
    [
      '超过大小限制，请只粘贴需要回复的部分。',
      'Too large. Paste just the relevant part.',
    ],
  ],
  [
    '送るまではファイルはアップロードされません。',
    [
      '点击发送前不会上传文件。',
      'The file stays on this device until you send.',
    ],
  ],
  [
    '内容のある UTF-8 のテキストファイルを選んでください。',
    ['请使用有效的非空 UTF-8 文本。', 'Use valid, non-empty UTF-8 text.'],
  ],
  [
    '添付メールへの返信案を元の言語で作成してください。未確認の事実は補わないでください。',
    [
      '请用原邮件的语言起草回复，不要编造未经确认的事实。',
      'Draft a reply in the original email’s language. Do not invent unverified details.',
    ],
  ],
  [
    'このアカウントでは資料庫が有効になっていません。利用をご希望の場合は管理者にお問い合わせください。会話への添付は資料庫に保存されません。',
    [
      '本账号尚未开通资料库。如需使用，请联系管理员。聊天附件不会存入资料库。',
      'Library access is off for this account. Contact your administrator to request access. Chat attachments are not saved here.',
    ],
  ],
  ['アップロードと検索', ['上传与搜索', 'Upload and search']],
  ['開始日時を指定する', ['预约一次执行', 'Schedule once']],
  ['開始日時（現地時間）', ['开始时间（本地时区）', 'Start time (local)']],
  [
    '24時間以内に1回だけ実行。予約時に1回分を消費し、中止しても戻りません。',
    [
      '仅限未来 24 小时。预约时使用 1 次额度，取消不退回。',
      'Within 24 hours. Uses one request at booking, even if cancelled.',
    ],
  ],
  ['予約する', ['确认预约', 'Schedule']],
  ['予約済み', ['已预约', 'Scheduled']],
  [
    '24時間以内で、試用終了の1分前より早い日時を選んでください。',
    [
      '请选未来 24 小时内、距试用结束超过 1 分钟的时间。',
      'Choose a future time within 24 hours and more than one minute before trial expiry.',
    ],
  ],
  [
    'この時刻以降に1回実行します。予約時に利用枠を1回使い、キャンセルしても戻りません。',
    [
      '在下列时间后执行一次。现在使用 1 次额度，取消不退回。',
      'Run once at or after this time? Uses one request now, even if cancelled.',
    ],
  ],
  [
    '予約を受け付けました。作業履歴から中止できます。',
    ['已预约，可在后台任务中取消。', 'Scheduled. You can cancel it in Tasks.'],
  ],
  [
    '通常のテキスト会話を暗号化して保存し、別の端末からも続けられます。直近200件・最長30日。添付付きの会話、資料検索、作業依頼は対象外です。保存は初期状態ではオフです。',
    [
      '普通文字对话加密保存，可跨设备继续。最多保留最近 200 条、最长 30 天。附件对话、检索和后台任务不保存到这里。默认关闭。',
      'Encrypted text chats follow you across devices. Up to 200 exchanges for 30 days. Excludes attachments, lookups and background tasks. Off by default.',
    ],
  ],
  ['会話を検索', ['搜索聊天记录', 'Search chats']],
  ['検索', ['搜索', 'Search']],
  ['前のページ', ['上一页', 'Previous']],
  ['次のページ', ['下一页', 'Next']],
  ['履歴をすべて削除', ['清空聊天记录', 'Clear history']],
  ['読み込み中…', ['正在加载…', 'Loading…']],
  ['このやり取りを削除', ['删除本轮对话', 'Delete exchange']],
  [
    'この質問と回答を削除しますか？',
    [
      '删除这条消息、回答和相关固定标记？',
      'Delete the message, answer and any pin?',
    ],
  ],
  [
    '保存を停止して履歴を削除',
    ['停止保存并清空记录', 'Stop saving and clear history'],
  ],
  ['会話の保存を有効にする', ['开启聊天记录', 'Enable chat history']],
  [
    '会話は保存されていません。',
    ['当前不保存聊天记录。', 'Chat history is off.'],
  ],
  ['一致する会話が見つかりませんでした。', ['没有匹配的记录。', 'No matches.']],
  [
    '保存された会話はありません。',
    ['还没有保存的聊天记录。', 'No saved chats.'],
  ],
  [
    '保存を停止し、このアカウントの会話履歴をすべて削除しますか？',
    [
      '停止保存并清空此账号的所有聊天记录和固定内容？',
      'Stop saving and delete all chats and pins on this account?',
    ],
  ],
  [
    'すべての会話履歴を削除しますか？ 保存設定は変わりません。',
    [
      '清空聊天记录和固定内容？保存设置不变。',
      'Clear history and pins? Your saving preference will not change.',
    ],
  ],
  [
    '会話履歴を更新できませんでした。再読み込みしてお試しください。',
    [
      '无法更新聊天记录，请刷新重试。',
      'Could not update history. Refresh and retry.',
    ],
  ],
  ['固定のみ', ['只看固定内容', 'Pinned only']],
  ['固定する', ['固定为记忆', 'Pin as context']],
  ['固定を解除', ['取消固定', 'Unpin']],
  [
    '固定メッセージはありません。',
    ['没有符合条件的固定消息。', 'No matching pins.'],
  ],
  [
    '自分の短いメッセージを3件まで固定すると、以後の通常チャットで回答モデルに共有します。固定解除後も直近の会話には残ります。履歴の削除・期限切れで固定も消えます。',
    [
      '可固定最多 3 条自己的短消息，供后续普通对话的回答模型参考。取消固定后仍可能作为近期对话使用。删除原记录或到期时一并清除。',
      'Pin up to 3 short messages of your own for the model to use in future text chats. Unpinned messages may still appear in recent context. Pins expire or disappear with their messages.',
    ],
  ],
  [
    'このメッセージを今後の通常チャットで回答モデルに共有しますか？',
    [
      '将这条消息作为后续普通聊天的参考发给回答模型？',
      'Share this message with the model as context for future text chats?',
    ],
  ],
  [
    '固定できません。3件の上限または履歴の状態をご確認ください。',
    [
      '无法修改固定内容，请检查 3 条上限或记录是否仍有效。',
      'Check the 3-pin limit and that the message is still available.',
    ],
  ],
  [
    '長いメッセージは固定できません。',
    ['此消息过长或含不支持的字符。', 'Too long or unsupported characters.'],
  ],
  ['表示中：', ['显示：', 'Showing: ']],
  [
    '前回の作業を引き続き表示します。',
    ['已接回进行中的任务。', 'Reconnected to work in progress.'],
  ],
  [
    '未完了・内容を見直してください',
    ['未完成，请检查任务内容', 'Incomplete · review the request'],
  ],
  ['中止済み', ['已停止', 'Stopped']],
  ['リーダー · 回答', ['负责人 · 回答', 'Lead · Answer']],
  ['ライター · 下書き', ['撰稿人 · 起草', 'Writer · Draft']],
  ['レビュアー · 確認', ['审核员 · 核对', 'Reviewer · Verify']],
  ['リサーチャー · 資料を確認', ['研究员 · 检索资料', 'Researcher · Library']],
  [
    'リサーチャー · 公開情報を確認',
    ['研究员 · 公开信息', 'Researcher · Public sources'],
  ],
  ['エンジニア · コード', ['工程师 · 代码', 'Engineer · Code']],
  ['作業を受け付けました', ['任务已接收', 'Task received']],
  ['作業履歴を見る', ['查看任务记录', 'View tasks']],
  ['チームの作業', ['团队进度', 'Team progress']],
  ['未完了', ['未完成', 'Incomplete']],
  ['状態不明', ['状态未知', 'Unknown']],
  [
    'バックグラウンドで作業を始めます。ページを閉じてもかまいません。',
    [
      '任务已在后台启动，可以关闭网页。',
      'Work started in the background. You can close this page.',
    ],
  ],
  [
    'メッセージと直近のやり取りは回答モデルへ送信されます。メールは送信されません。',
    [
      '消息和近期对话会发送给回答模型，不会发送邮件。',
      'The model receives your message and recent context. No email is sent.',
    ],
  ],
  [
    '天気は気象庁の公開情報を読み取ります。',
    [
      '天气数据来自日本气象厅。',
      'Weather data comes from the Japan Meteorological Agency.',
    ],
  ],
  [
    '「ウェブで検索：検索語」と送ると、後ろの検索語だけが Brave Search に送られます。機密情報は含めないでください。',
    [
      '发送「ウェブで検索：关键词」只会把关键词交给 Brave Search，请勿包含敏感信息。',
      'Send “ウェブで検索：query” to share just the query with Brave Search. Do not include sensitive information.',
    ],
  ],
  [
    '接続を確認しています。作業履歴からも確認できます。',
    [
      '正在重新连接，也可以查看任务记录。',
      'Reconnecting. You can also check the task list.',
    ],
  ],
  [
    'リーダーが必要に応じて担当を分けます。この依頼だけを暗号化して保存します。 添付・過去の会話・外部操作は対象外です。利用枠を1回使います。',
    [
      '按需分工，仅加密保存本次任务。不含附件、历史或外部操作。使用 1 次额度。',
      'Delegates as needed. Only this task is saved encrypted. Excludes files, prior chats and external actions. Uses 1 request.',
    ],
  ],
  [
    'この依頼だけを暗号化して保存します。 添付・過去の会話・外部操作は対象外です。利用枠を1回使います。',
    [
      '仅加密保存本次任务。不含附件、历史或外部操作。使用 1 次额度。',
      'Only this task is saved encrypted. Excludes files, prior chats and external actions. Uses 1 request.',
    ],
  ],
  ['ログイン', ['登录', 'Sign in']],
  ['新規登録', ['注册', 'Create account']],
  ['ログアウト', ['退出', 'Sign out']],
  ['確認メールを再送', ['重发验证邮件', 'Resend verification']],
  ['パスワードを忘れた', ['忘记密码', 'Forgot password']],
  ['メールアドレス', ['邮箱地址', 'Email address']],
  ['パスワード', ['密码', 'Password']],
  [
    '確認済みのメールアドレスでログインしてください。',
    [
      '使用已验证的邮箱，回到你的工作空间。',
      'Return to your workspace with your verified email.',
    ],
  ],
  ['お問い合わせ対応', ['你的 AI 团队', 'Your AI team']],
  [
    'いつもの仕事を、ひとつずつ。',
    ['交给团队，掌握进度。', 'Your team, in one place.'],
  ],
  [
    '返信案づくりをリーダーに依頼し、最後はご自身で確認できます。',
    [
      '和负责人聊需求，查看团队进度，审核每一份成果。',
      'Brief your lead, follow progress and review the work.',
    ],
  ],
  ['トライアルを申し込む', ['申请试用', 'Apply for a trial']],
  [
    'メール確認後に運営が審査します。無料トライアルにクレジットカードは不要です。',
    [
      '邮箱验证后由运营人员审核。免费试用无需信用卡。',
      'We review applications after email verification. No card required.',
    ],
  ],
  ['お名前', ['姓名', 'Name']],
  [
    '会社・チーム名（任意）',
    ['公司或团队（选填）', 'Company or team (optional)'],
  ],
  ['12文字以上', ['至少 12 个字符', 'At least 12 characters']],
  ['確認メールを送る', ['发送验证邮件', 'Send verification email']],
  ['利用条件', ['服务条款', 'Terms']],
  ['と', ['和', ' and ']],
  ['プライバシー通知', ['隐私政策', 'Privacy notice']],
  ['を確認しました。', ['已阅读并确认。', ' acknowledged.']],
  ['登録済みの方は', ['已有账号？', 'Already registered?']],
  ['確認メールをご確認ください', ['请查收验证邮件', 'Check your inbox']],
  [
    'メール内のリンクで確認すると、審査状況を確認できます。',
    [
      '点击邮件中的链接后可查看审核状态。',
      'Open the link in your email to see your review status.',
    ],
  ],
  [
    '見つからない場合は迷惑メールを確認するか、',
    ['如未收到，请检查垃圾邮件或', 'Check spam or '],
  ],
  ['再送', ['重发', 'resend']],
  ['してください。', ['。', '.']],
  ['ログインへ', ['去登录', 'Sign in']],
  ['ログインに戻る', ['返回登录', 'Back to sign in']],
  ['メールアドレスを確認', ['验证邮箱', 'Verify email']],
  ['メール確認が完了しました', ['邮箱已验证', 'Email verified']],
  [
    'ログインすると、トライアルの審査状況を確認できます。',
    ['登录后查看试用审核状态。', 'Sign in to check your trial status.'],
  ],
  ['パスワードを再設定', ['重置密码', 'Reset password']],
  ['パスワードの再設定', ['重置密码', 'Reset password']],
  [
    '登録したメールアドレスを入力してください。',
    ['请输入注册邮箱。', 'Enter the email you signed up with.'],
  ],
  [
    '新しいパスワードを入力してください。',
    ['请输入新密码。', 'Enter your new password.'],
  ],
  ['パスワードを変更', ['更新密码', 'Change password']],
  ['パスワードを変更しました', ['密码已更新', 'Password changed']],
  [
    '新しいパスワードでログインできます。',
    ['可以用新密码登录了。', 'Use your new password to sign in.'],
  ],
  ['メールを送る', ['发送邮件', 'Send email']],
  [
    '対象のアカウントがある場合は、メールを送信します。',
    [
      '如账号存在，我们会发送邮件。',
      'If the account exists, we will send an email.',
    ],
  ],
  ['処理中…', ['处理中…', 'Working…']],
  [
    'メールアドレスとパスワードを確認してください。登録直後の場合は先にメールを確認してください。',
    [
      '请检查邮箱和密码。新账号请先验证邮箱。',
      'Check your credentials. New users must verify their email first.',
    ],
  ],
  [
    '処理できませんでした。少し時間をおいて再度お試しください。',
    ['操作失败，请稍后重试。', 'Please try again shortly.'],
  ],
  ['マイオフィス', ['我的办公室', 'My office']],
  ['オフィス', ['办公室', 'Office']],
  ['会話履歴', ['聊天记录', 'Chat history']],
  ['作業履歴', ['后台任务', 'Tasks']],
  ['資料庫', ['资料库', 'Library']],
  ['設定', ['设置', 'Settings']],
  ['利用状況', ['用量', 'Usage']],
  ['AI Office を試す', ['试用 AI Office', 'Try AI Office']],
  ['リーダー', ['负责人', 'Leader']],
  ['あなた', ['你', 'You']],
  ['あなたの AI アシスタント', ['你的 AI 助手', 'Your AI assistant']],
  ['オフィスを見る ↓', ['查看办公室 ↓', 'View office ↓']],
  [
    '今日は何をしましょうか？',
    ['今天想做些什么？', 'What can I help you with?'],
  ],
  [
    '質問、下書き、修正のお願いまで、そのまま話しかけてください。',
    [
      '可以直接提问、交代任务，或给出修改意见。',
      'Ask a question, start a draft or request a revision.',
    ],
  ],
  [
    'この試用枠では下の例で下書きと修正を試せます。',
    [
      '当前试用可以用下方示例体验起草和修改。',
      'Use these examples to try drafting and revisions.',
    ],
  ],
  [
    '納期の返信案を作る',
    ['起草日文交期回复', 'Draft a delivery reply in Japanese'],
  ],
  ['起草中文报价回复', ['起草中文报价回复', 'Draft a quote in Chinese']],
  ['承認する（送信なし）', ['批准（不发送）', 'Approve without sending']],
  ['差し戻し', ['退回修改', 'Request edits']],
  ['中止', ['停止', 'Stop']],
  ['リーダーにメッセージを送る…', ['给负责人发消息…', 'Message your leader…']],
  ['＋ 添付', ['＋ 附件', '＋ Attach']],
  ['資料を調べる', ['查资料', 'Find sources']],
  ['送る ↑', ['发送 ↑', 'Send ↑']],
  ['回答待ち…', ['等待回答…', 'Waiting…']],
  ['リーダーが回答を作成中…', ['负责人正在回复…', 'Your leader is replying…']],
  ['回答をダウンロード', ['下载回答', 'Download answer']],
  ['あなたのオフィス', ['你的办公室', 'Your office']],
  ['依頼を待っています', ['等待任务', 'Ready for work']],
  ['会話へ ↓', ['回到对话 ↓', 'Chat ↓']],
  ['下書き担当', ['起草专员', 'Writer']],
  ['レビュー担当', ['审核专员', 'Reviewer']],
  ['待機中', ['待命', 'Ready']],
  ['作業中', ['工作中', 'Working']],
  ['完了', ['已完成', 'Done']],
  [
    '送信すると利用枠を1回使います。このやり取りは保存されず、メールも送信されません。',
    [
      '每次发送使用 1 次额度。不保存本轮对话，不发送邮件。',
      'Uses 1 request. This exchange is not saved. No email is sent.',
    ],
  ],
  [
    '送信すると利用枠を1回使います。このやり取りは会話履歴に保存されます。',
    [
      '每次发送使用 1 次额度。本轮对话将保存至历史。',
      'Uses 1 request. Saved in chat history.',
    ],
  ],
  ['バックグラウンドの作業', ['后台任务', 'Background work']],
  [
    'この画面を閉じても処理は続きます。結果は7日以内に確認・保存してください。',
    [
      '关掉页面后任务会继续。请在 7 天内查看并保存结果。',
      'Tasks continue after you leave. Save results within 7 days.',
    ],
  ],
  ['作業の詳細', ['任务详情', 'Task details']],
  ['結果をダウンロード', ['下载结果', 'Download result']],
  ['詳細を見る', ['查看详情', 'View details']],
  ['オフィス設定', ['办公室设置', 'Office settings']],
  [
    'このアカウントで使える機能と、データの扱いを確認します。',
    [
      '查看账号可用功能和数据处理方式。',
      'Check available features and how data is handled.',
    ],
  ],
  ['リーダーができること', ['负责人能做什么', 'Leader capabilities']],
  ['会話と下書き', ['对话和起草', 'Chat and drafts']],
  ['担当者への分担', ['团队分工', 'Delegation']],
  ['利用可能', ['可用', 'Available']],
  ['未提供', ['未开启', 'Unavailable']],
  ['サンプルのみ', ['仅示例', 'Examples only']],
  [
    '現在の利用枠と期限を確認します。有料請求は発生しません。',
    [
      '查看剩余次数和有效期。暂不收费。',
      'Check your allowance and expiry. No charges.',
    ],
  ],
  ['残りの利用回数', ['剩余次数', 'Remaining']],
  ['使用済み / 上限', ['已用 / 上限', 'Used / limit']],
  ['利用期限', ['有效期至', 'Expires']],
  ['保存した作業はありません。', ['还没有已保存任务。', 'No saved tasks yet.']],
  ['削除', ['删除', 'Delete']],
  [
    '試用の承認をお待ちください。',
    ['请等待试用审核。', 'Your trial is awaiting approval.'],
  ],
  ['トライアル期間が終了しました。', ['试用已结束。', 'Your trial has ended.']],
  ['続けて編集', ['继续修改', 'Continue editing']],
  [
    '入力欄を上書きせずに、先に下書きを保存してください。',
    ['请先保存输入框里的草稿。', 'Save the draft in your composer first.'],
  ],
  [
    '長い結果は先頭部分だけを入力します。続けますか？',
    [
      '结果较长，只带入开头部分，继续吗？',
      'Only the first part fits. Continue?',
    ],
  ],
  [
    '以下の内容を修正してください：',
    ['请修改以下内容：', 'Please revise the following:'],
  ],
  ['作業オプション', ['任务选项', 'Task options']],
  [
    'ページを閉じても続ける（作業と結果を7日間保存）',
    [
      '关掉网页后继续（任务和结果保存 7 天）',
      'Continue in the background (save task and result for 7 days)',
    ],
  ],
  [
    '完了・失敗を Telegram に通知する',
    [
      '完成或失败时通知 Telegram',
      'Notify me on Telegram when finished or failed',
    ],
  ],
  ['サンプルから選んで試す', ['体验示例', 'Try a sample']],
  ['サンプルを選ぶ', ['选择示例', 'Choose a sample']],
  ['リーダーに依頼する', ['交给负责人', 'Ask your leader']],
  ['未連携', ['未绑定', 'Not linked']],
  ['Telegram の連携', ['绑定 Telegram', 'Telegram connection']],
  [
    '連携後は Telegram の個人チャットでも、同じ依頼の進捗や下書きを確認できます。機密情報は送らないでください。',
    [
      '绑定后可在 Telegram 私聊查看进度和草稿。请勿发送敏感信息。',
      'Track progress and drafts in a private Telegram chat. Do not send sensitive data.',
    ],
  ],
  ['連携リンクを作る', ['生成绑定链接', 'Create link']],
  ['連携を解除する', ['解除绑定', 'Unlink']],
  ['連携を確定', ['确认绑定', 'Confirm']],
  ['Telegram と連携済み', ['已绑定 Telegram', 'Telegram linked']],
  ['Telegram を開く', ['打开 Telegram', 'Open Telegram']],
  ['Telegram に表示された確認コード', ['Telegram 验证码', 'Telegram code']],
  ['公開情報の参照', ['公开信息', 'Public sources']],
  [
    '質問、文章の作成・修正。利用可能な場合は「会話履歴」で保存を管理できます。',
    [
      '提问、起草和修改。启用历史后可管理聊天记录。',
      'Ask, draft and revise. Manage saved chats when history is enabled.',
    ],
  ],
  [
    '依頼ごとに保存を選ぶと、ページを閉じても続きます。',
    [
      '单独保存的任务在关掉网页后继续运行。',
      'Saved tasks continue when you close the page.',
    ],
  ],
  [
    '保存した文章作成の依頼は、必要に応じて下書きとレビューに分けます。',
    ['按需分配起草和审核步骤。', 'Delegate drafting and review when needed.'],
  ],
  [
    '通常の会話で使える公開情報です。メールや個人アカウントにはアクセスしません。',
    [
      '可用于对话的公开信息，不读取私人账号或邮件。',
      'Public sources only. No access to private accounts or mail.',
    ],
  ],
  ['添付を外す', ['移除附件', 'Remove attachment']],
  ['スポンサー', ['赞助', 'Sponsored']],
  [
    '未保存の入力は失われます。言語を変更しますか？',
    [
      '切换语言将丢失当前输入，继续吗？',
      'Switch language and discard unsaved input?',
    ],
  ],
  [
    'リーダーが必要に応じて担当を分けます。この依頼だけを暗号化して保存します。',
    [
      '按需分工，仅加密保存本次任务。',
      'Delegates as needed. Only this task is saved encrypted.',
    ],
  ],
  [
    'この依頼だけを暗号化して保存します。',
    ['仅加密保存本次任务。', 'Only this task is saved encrypted.'],
  ],
  [
    '添付・過去の会話・外部操作は対象外です。利用枠を1回使います。',
    [
      '不含附件、历史或外部操作。使用 1 次额度。',
      'Excludes files, prior chats and external actions. Uses 1 request.',
    ],
  ],
]);
const choices = ['ja', 'zh', 'en'];
const key = 'rax-office-language';
function preference() {
  const query = new URLSearchParams(location.search).get('lang');
  if (choices.includes(query)) {
    try {
      localStorage.setItem(key, query);
    } catch {}
    return query;
  }
  try {
    const saved = localStorage.getItem(key);
    if (choices.includes(saved)) return saved;
  } catch {}
  return 'ja';
}
export const language = preference();
export function tr(text) {
  if (language === 'ja' || !text) return text;
  const copy = labels.get(text.trim())?.[language === 'zh' ? 0 : 1];
  return copy === undefined ? text : text.replace(text.trim(), copy);
}
export function translateShell(parent) {
  if (language === 'ja') return;
  const walker = document.createTreeWalker(parent, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const n = walker.currentNode;
    n.nodeValue = tr(n.nodeValue);
  }
  for (const field of parent.querySelectorAll('[placeholder]'))
    field.placeholder = tr(field.placeholder);
  for (const field of parent.querySelectorAll('[aria-label]'))
    field.setAttribute('aria-label', tr(field.getAttribute('aria-label')));
}
export function languagePicker(host) {
  document.documentElement.lang = language;
  document.title = 'RAX AI Office · ' + tr('マイオフィス');
  const picker = document.createElement('select');
  picker.className = 'office-language';
  picker.setAttribute('aria-label', 'Language / 语言 / 言語');
  for (const [i, name] of ['日本語', '中文', 'English'].entries())
    picker.add(new Option(name, choices[i]));
  picker.value = language;
  picker.onchange = () => {
    const unsaved =
      document.querySelector('#office-chat-log > *') ||
      [
        ...document.querySelectorAll(
          'textarea,input:not([type=checkbox]):not([type=hidden]):not([type=radio])',
        ),
      ].some((n) => n.value);
    if (
      unsaved &&
      !window.confirm(tr('未保存の入力は失われます。言語を変更しますか？'))
    ) {
      picker.value = language;
      return;
    }
    try {
      localStorage.setItem(key, picker.value);
    } catch {}
    const url = new URL(location.href);
    url.searchParams.set('lang', picker.value);
    location.replace(url);
  };
  host.append(picker);
}
