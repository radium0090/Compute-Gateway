export const officeTextExtensions = [
  '.txt',
  '.md',
  '.csv',
  '.tsv',
  '.json',
] as const;

export function hasOfficeTextControls(text: string): boolean {
  for (const character of text) {
    const code = character.charCodeAt(0);
    if (
      (code < 32 && code !== 9 && code !== 10 && code !== 13) ||
      (code >= 127 && code <= 159) ||
      (character.length === 1 && code >= 0xd800 && code <= 0xdfff)
    )
      return true;
  }
  return false;
}

export function isOfficeTextTitle(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 160 &&
    !/[\t\r\n]/u.test(name) &&
    !hasOfficeTextControls(name) &&
    officeTextExtensions.some((extension) =>
      name.toLowerCase().endsWith(extension),
    )
  );
}
