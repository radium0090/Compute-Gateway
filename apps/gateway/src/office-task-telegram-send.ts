/** Send only a generic status and an authenticated Console link. A Telegram
 * recipient never receives the job ID, customer content, or an access token. */
export async function postOfficeTaskNotice(
  input: unknown,
  token: string,
  link: string,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  if (
    typeof input !== 'object' ||
    input === null ||
    !('chatId' in input) ||
    !('outcome' in input) ||
    typeof input.chatId !== 'number' ||
    !Number.isSafeInteger(input.chatId) ||
    input.chatId <= 0 ||
    (input.outcome !== 'completed' &&
      input.outcome !== 'failed' &&
      input.outcome !== 'mail') ||
    !/^\d{5,20}:[A-Za-z0-9_-]{20,100}$/u.test(token)
  )
    return false;
  const destination = URL.parse(link);
  if (
    destination?.protocol !== 'https:' ||
    destination.username ||
    destination.password ||
    destination.pathname !== '/console/office' ||
    destination.hash ||
    destination.search !==
      (input.outcome === 'mail'
        ? '?product=office&view=settings'
        : '?product=office&view=tasks')
  )
    return false;
  try {
    const response = await fetcher(
      'https://api.telegram.org/bot' + token + '/sendMessage',
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(4_000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          chat_id: input.chatId,
          text:
            input.outcome === 'mail'
              ? 'RAX AI Office：確認する項目があります。Office の設定をご覧ください。'
              : input.outcome === 'completed'
                ? 'RAX AI Office：バックグラウンドの作業が完了しました。'
                : 'RAX AI Office：作業を完了できませんでした。状況をご確認ください。',
          reply_markup: {
            inline_keyboard: [
              [{ text: 'Office で確認する', url: destination.href }],
            ],
          },
        }),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      return false;
    }
    const result: unknown = await response.json();
    return (
      typeof result === 'object' &&
      result !== null &&
      'ok' in result &&
      result.ok === true
    );
  } catch {
    // Never emit upstream URLs/results: a URL contains the bot credential.
    return false;
  }
}
