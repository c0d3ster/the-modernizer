import { describe, expect, it } from 'vitest'

import { compactHtml, htmlToText } from './page-html.js'

const QUOTE = 'They were onsite within 90 min. Top notch service.'
const HTML = `<script>var a = "<p>no</p>"</script><figure class="wp"><img data-meta="{&quot;a&quot;:1}" data-caption="<p>x > y</p>" src="/scan.jpg" srcset="${'/scan.jpg 1w, '.repeat(80)}" alt="" class="x"></figure><div><span>${QUOTE}</span> &#8217;25 &amp; on</div>`

describe('compactHtml', () => {
  it('keeps text, links and image sources and drops the rest', () => {
    expect(compactHtml(HTML)).toBe(`<figure><img src="/scan.jpg"></figure> ${QUOTE} &#8217;25 &amp; on`)
    expect(compactHtml('<a class="b" href="/x" data-y="1">Go</a>')).toBe('<a href="/x">Go</a>')
  })
})

describe('compactHtml forms', () => {
  it('keeps what a form field says and drops hidden tokens', () => {
    const form = '<form action="/subscribe" class="f"><input type="hidden" name="nonce" value="abc123longtoken"><input type="email" placeholder="Your email" data-type="x"><input type="submit" value="Join" aria-label="Join the list"></form>'
    expect(compactHtml(form)).toBe('<form action="/subscribe"><input type="email" placeholder="Your email"><input type="submit" value="Join" aria-label="Join the list"></form>')
  })
})

describe('lazy images', () => {
  it('uses the real address when src is missing or a placeholder', () => {
    expect(compactHtml('<img src="data:image/gif;base64,R0" data-src="/real.jpg" alt="Van">')).toBe('<img src="/real.jpg" alt="Van">')
    expect(compactHtml('<img src="/shown.jpg" data-src="/other.jpg">')).toBe('<img src="/shown.jpg">')
  })
})

describe('htmlToText', () => {
  it('returns decoded visible text', () => {
    expect(htmlToText(HTML)).toBe(`${QUOTE} ’25 & on`)
  })
})
