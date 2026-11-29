/**
 * Text placed between `<tag>` markers in an agent's message, as data. Every closing marker of that tag the text
 * holds, in any case and spacing, loses its `<`, so the text cannot end the block and speak as the message.
 */
export function dataBlock(tag: string, text: string): string {
  const closing = new RegExp(`<(\\s*/\\s*${tag}(?![\\w-]))`, 'gi')
  return `<${tag}>\n${text.replace(closing, '&lt;$1')}\n</${tag}>`
}
