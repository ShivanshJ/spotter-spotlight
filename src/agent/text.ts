// Explicit set, not String.prototype.trim or \s: both SDKs must strip the same characters.
const SPACE = ' \t\r\n'

export function trimText(text: string): string {
  let start = 0
  let end = text.length
  while (start < end && SPACE.includes(text[start])) start++
  while (end > start && SPACE.includes(text[end - 1])) end--
  return text.slice(start, end)
}

export function inline(text: string): string {
  return trimText(text.replace(/[ \t\r\n]+/g, ' '))
}

// Counts code points, so an emoji is never split. Python's text[:max] agrees.
export function cutText(text: string, max: number): string {
  let cut = ''
  let count = 0
  for (const point of text) {
    if (count++ === max) break
    cut += point
  }
  return cut
}
