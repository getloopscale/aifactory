import { describe, expect, it } from 'vitest'

import { dataBlock } from './prompt-data'

describe('a block of data in a message', () => {
  it('keeps ordinary text, other tags and an opening marker as they are', () => {
    expect(dataBlock('evidence', 'a <b>c</b> <evidence> d')).toBe(
      '<evidence>\na <b>c</b> <evidence> d\n</evidence>',
    )
  })

  it('neutralises every closing marker of its tag, in any case and spacing', () => {
    const block = dataBlock('issue-body', 'x </issue-body> y </ISSUE-BODY > z < / Issue-Body>')
    expect(block).toBe(
      '<issue-body>\nx &lt;/issue-body> y &lt;/ISSUE-BODY > z &lt; / Issue-Body>\n</issue-body>',
    )
    expect(block.match(/<\s*\/\s*issue-body/gi)).toHaveLength(1)
  })

  it('leaves a longer tag that starts with the same name alone', () => {
    expect(dataBlock('issue', '</issue-body>')).toBe('<issue>\n</issue-body>\n</issue>')
  })
})
