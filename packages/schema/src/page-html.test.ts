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

  it('prefers the lazy source over a placeholder file', () => {
    expect(compactHtml('<img src="/blank.gif" data-src="/real.jpg" alt="Van">')).toBe('<img src="/real.jpg" alt="Van">')
    expect(compactHtml('<img src="/wp-content/plugins/lazy/placeholder.png" data-lazy-src="/real.jpg">')).toBe('<img src="/real.jpg">')
    expect(compactHtml('<img src="/photos/blank-wall.jpg">')).toBe('<img src="/photos/blank-wall.jpg">')
    expect(compactHtml('<img src="/photos/van.jpg" data-src="/other.jpg">')).toBe('<img src="/photos/van.jpg">')
  })

  it('falls back to the widest srcset entry', () => {
    expect(compactHtml('<img srcset="/s.jpg 300w, /l.jpg 1200w, /m.jpg 600w" alt="Van">')).toBe('<img src="/l.jpg" alt="Van">')
    expect(compactHtml('<img data-srcset="/s.jpg 300w, /l.jpg 1200w">')).toBe('<img src="/l.jpg">')
    expect(compactHtml('<img src="data:image/gif;base64,R0" srcset="/s.jpg 1x, /l.jpg 2x">')).toBe('<img src="/l.jpg">')
    expect(compactHtml('<img src="/blank.gif" srcset="https://cdn.test/w_300,h_200/a.jpg 300w">')).toBe('<img src="https://cdn.test/w_300,h_200/a.jpg">')
  })
})

describe('background photos', () => {
  it('turns a CSS background image into an image', () => {
    expect(compactHtml('<div class="hero" style="background-image: url(/uploads/hero.jpg); height: 400px"><h1>Hi</h1></div>')).toBe('<img src="/uploads/hero.jpg"> <h1>Hi</h1>')
    expect(compactHtml(`<div style="background: #fff url('/a.jpg') no-repeat">x</div><section style='background-image:url(&quot;/b.jpg&quot;)'>y</section>`)).toBe('<img src="/a.jpg"> x <section><img src="/b.jpg">y</section>')
    expect(compactHtml('<div style="color: red">x</div>')).toBe('x')
  })
})

describe('htmlToText', () => {
  it('returns decoded visible text', () => {
    expect(htmlToText(HTML)).toBe(`${QUOTE} ’25 & on`)
  })
})
