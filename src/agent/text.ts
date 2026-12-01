const EDGE_SPACE = /^[ \t\r\n]+|[ \t\r\n]+$/g

// Explicit classes, not String.prototype.trim or \s: both SDKs must strip the same characters.
export function trimText(text: string): string {
  return text.replace(EDGE_SPACE, '')
}

export function inline(text: string): string {
  return trimText(text.replace(/[ \t\r\n]+/g, ' '))
}
