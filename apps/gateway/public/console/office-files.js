const encoder = new TextEncoder();

/** Save a local download, without uploading or opening a file in the Console. */
export async function downloadOfficeFile(content, name) {
  const filename = name.replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, '_').trim();
  const bytes =
    content instanceof Blob
      ? new Uint8Array(await content.arrayBuffer())
      : encoder.encode(content);
  // Preserve the original bytes under a fixed, non-renderable MIME type.
  // Encode the payload separately so none of it becomes part of the URL syntax.
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8_192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8_192));
  }
  const link = document.createElement('a');
  link.setAttribute('download', filename || 'office.txt');
  link.href = `data:application/octet-stream;base64,${encodeURIComponent(btoa(binary))}`;
  document.body.append(link);
  link.click();
  link.remove();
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
  return officeTextAttachment(name, text);
}

// Used for decoded files and pasted text after checking the byte limit.
export function officeTextAttachment(name, text) {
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
