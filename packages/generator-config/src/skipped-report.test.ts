import { describe, expect, it } from 'vitest'
import { skippedLines, skippedReport } from './skipped-report.js'

describe('skippedLines', () => {
  it('says what each item is and where it was', () => {
    expect(
      skippedLines([
        { kind: 'form', summary: 'Form with Name, Email', pages: ['/', '/about/'], everyPage: true },
        { kind: 'form', summary: 'Form with Your email', target: 'list.example.com', pages: ['/'] },
        { kind: 'embed', summary: 'Google Map', target: 'www.google.com/maps/embed', pages: ['/a', '/b', '/c', '/d', '/e', '/f', '/g'] },
      ])
    ).toEqual([
      'Form with Name, Email (every page)',
      'Form with Your email, sent to list.example.com (/)',
      'Google Map (/a, /b, /c, /d, /e and 2 more)',
    ])
  })
})

describe('skippedReport', () => {
  it('says so when nothing was left out', () => {
    expect(skippedReport([])).toContain('Nothing')
  })

  it('does not claim all clear for a schema that never checked', () => {
    const report = skippedReport()
    expect(report).not.toContain('Nothing')
    expect(report).toContain('Extract the site again')
  })

  it('lists left-out items and the problems the generator could not fix', () => {
    const report = skippedReport([{ kind: 'form', summary: 'Form with Name', pages: ['/'] }], ['Home: link the yelp profile'])
    expect(report).toContain('- Form with Name (/)')
    expect(report).toContain('## Problems the generator could not fix')
    expect(report).toContain('- Home: link the yelp profile')
  })
})
