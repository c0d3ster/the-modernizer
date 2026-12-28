import { describe, expect, it } from 'vitest'
import { skippedContent } from './skipped-content.js'

const page = (path: string, body: string): { url: string; rawHtml: string } => ({ url: `https://example.com${path}`, rawHtml: `<html><body>${body}</body></html>` })

const CONTACT_FORM = `<footer><form method="post">
  <label for="n">Name<span>(required)</span></label><input id="n" type="text">
  <label for="e">Email *</label><input id="e" type="email">
  <div class="jetpack-combobox-dropdown"><input type="text" placeholder="Search countries"></div>
  <label>Message <textarea></textarea></label>
  <input type="text" name="g12-honeypot" aria-label="Δ">
  <input type="hidden" name="token"><button type="submit">Send</button>
</form></footer>`

describe('skippedContent', () => {
  it('names a form by the fields a visitor fills in, once for every page it is on', () => {
    const items = skippedContent([page('/', CONTACT_FORM), page('/about/', CONTACT_FORM)], [])
    expect(items).toEqual([{ kind: 'form', summary: 'Form with Name, Email, Message', pages: ['/', '/about/'], everyPage: true }])
  })

  it('lists the pages of a form that is not everywhere, and where it sends entries when that is another site', () => {
    const signup = '<form action="https://list.example-mail.com/subscribe"><input type="email" placeholder="Your email"></form>'
    const items = skippedContent([page('/', signup), page('/about/', '<p>About</p>')], [])
    expect(items).toEqual([{ kind: 'form', summary: 'Form with Your email', target: 'list.example-mail.com', pages: ['/'] }])
  })

  it('reports a chat widget whose frame has no address yet', () => {
    expect(skippedContent([page('/', '<iframe title="Wix Chat"></iframe>')], [])).toEqual([{ kind: 'embed', summary: 'Live chat', pages: ['/'] }])
  })

  it('leaves out search boxes, comment boxes and the platform\'s own bars', () => {
    const html = `<form role="search"><input type="search" name="s"></form>
      <form id="commentform"><textarea aria-label="Comment"></textarea></form>
      <div id="eu-cookie-law"><form><input type="submit" value="Close and accept"><input type="text" placeholder="Your name"></form></div>`
    expect(skippedContent([page('/', html)], [])).toEqual([])
  })

  it('reports a map or video the schema did not keep, and not one an embed block kept', () => {
    const html = `<iframe src="https://www.google.com/maps/embed?pb=1"></iframe>
      <iframe src="https://www.youtube.com/embed/abc"></iframe>
      <iframe src="https://www.googletagmanager.com/ns.html?id=1" width="0" height="0"></iframe>`
    const kept = [{ type: 'embed' as const, embedHtml: '<iframe src="https://www.youtube.com/embed/abc"></iframe>' }]
    expect(skippedContent([page('/contact/', html)], kept)).toEqual([
      { kind: 'embed', summary: 'Google Map', target: 'www.google.com/maps/embed', pages: ['/contact/'] },
    ])
  })

  it('reports a form whose fields have no readable labels', () => {
    const html = '<form><input type="text" name="field1"><input type="text" name="field2"></form>'
    expect(skippedContent([page('/', html)], [])).toEqual([{ kind: 'form', summary: 'Form with 2 unlabeled fields', pages: ['/'] }])
  })

  it('survives a field id with a quote or backslash', () => {
    const html = String.raw`<form><label for="a\">Name</label><input id="a\" type="text"><input id='x"y' type="text" placeholder="Email"></form>`
    expect(skippedContent([page('/', html)], [])[0]?.summary).toContain('Email')
  })

  it('finds a lazy-loaded frame', () => {
    const html = '<iframe src="about:blank" data-src="https://www.youtube.com/embed/abc"></iframe><iframe data-lazy-src="https://www.google.com/maps/embed?pb=1"></iframe>'
    expect(skippedContent([page('/', html)], []).map((item) => item.summary)).toEqual(['YouTube video', 'Google Map'])
  })

  it('does not count a map with another query as kept, and counts one kept as a contact map', () => {
    const html = '<iframe src="https://www.google.com/maps/embed?pb=2"></iframe>'
    const keptOther = [{ type: 'embed' as const, embedHtml: '<iframe src="https://www.google.com/maps/embed?pb=1"></iframe>' }]
    expect(skippedContent([page('/', html)], keptOther)).toHaveLength(1)
    const keptContact = [{ type: 'contact_info' as const, mapEmbedUrl: 'https://www.google.com/maps/embed?pb=2' }]
    expect(skippedContent([page('/', html)], keptContact)).toEqual([])
  })
})
