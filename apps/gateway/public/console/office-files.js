const plainText = 'text/plain;charset=utf-8';
const encoder = new TextEncoder();

/** Save a local download, without uploading or opening a file in the Console. */
export function downloadOfficeFile(content, name) {
  const filename = name.replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, '_').trim();
  const data =
    content instanceof Blob
      ? content.slice(0, content.size, plainText)
      : new Blob([content], { type: plainText });
  const url = URL.createObjectURL(data);
  const link = document.createElement('a');
  link.download = filename || 'office.txt';
  link.href = url;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export async function readOfficeAttachment(file, limits) {
  const name = file.name.trim();
  if (
    !name ||
    name.length > 160 ||
    /[\\/\p{Cc}]/u.test(name) ||
    !limits.extensions.some((extension) =>
      name.toLowerCase().endsWith(extension),
    )
  )
    throw new Error('対応するテキストファイルを選んでください。');
  if (file.size > limits.max_bytes)
    throw new Error(
      '添付できるのは小さなテキストファイルのみです。容量を確認してください。',
    );
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(
      await file.arrayBuffer(),
    );
  } catch {
    throw new Error('UTF-8 のテキストファイルを選んでください。');
  }
  if (
    !text.trim() ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(text)
  )
    throw new Error('内容のある UTF-8 のテキストファイルを選んでください。');
  return { name, text, allow_model_processing: true };
}

/** Don't send the entire tab's chat log or previous attachments to the model. */
export function contextForOfficeChat(turns, attachment) {
  let size = attachment
    ? encoder.encode(JSON.stringify(attachment)).byteLength
    : 0;
  const context = [];
  for (const turn of turns.slice(-6).reverse()) {
    size += encoder.encode(JSON.stringify(turn)).byteLength;
    if (size > 3800) break;
    context.unshift(turn);
  }
  return context;
}
