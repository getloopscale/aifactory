/**
 * Text that came from an agent, a pull request or a repository, made safe to put in a public comment: no
 * mention notifies anybody, no HTML (the marker included) is read as such, and no markdown is live. Brackets
 * become parentheses, so an image, a link or a reference never forms, and the `//` of a URL and the `www.`
 * of an address are broken, so GitHub autolinks nothing and fetches nothing.
 */
export const plain = (text: string): string =>
  text
    .replace(/</g, '&lt;')
    .replace(/@/g, '@\u200b')
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .replace(/:\/\//g, ':\u200b//')
    .replace(/\bwww\./gi, (m) => `${m.slice(0, 3)}\u200b.`)
    .slice(0, 2_000)
