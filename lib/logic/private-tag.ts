// `#비공개` / `#private` marker: text or tags carrying it never leave the dashboard (ask tools, Drive summary).
export const PRIVATE_TAG = /^(비공개|private)$/i;
export const PRIVATE_IN_BODY = /#(비공개|private)(?![\p{L}\p{N}_-])/iu;

/** True when free text contains the private marker. */
export function isPrivateText(text: string): boolean {
  return PRIVATE_IN_BODY.test(text);
}
