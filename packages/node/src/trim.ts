// The API removes the same characters around a license key and around a fingerprint. The method trim
// also removes a byte order mark, and it keeps U+0085.
export function trimWhiteSpace(text: string): string {
  return text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
}
