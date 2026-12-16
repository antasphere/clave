import { describe, expect, it } from 'vitest'
import { MAX_NAME_CHARS, nameOfPlace, textOfHtml, titleOfHtml } from './page-name'

// PRDCT-6516: a page shown beside a session is named by its own title.
describe("a page's own title", () => {
  it('is its <title>, on one line, its entities read', () => {
    expect(
      titleOfHtml('<html><head><title>  Why a parcel\n misses its truck </title></head>')
    ).toBe('Why a parcel misses its truck')
    expect(
      titleOfHtml(
        '<TITLE lang="fr">L&#39;&eacute;t&#233; &middot; &laquo;&nbsp;guide&nbsp;&raquo; &amp; co</TITLE>'
      )
    ).toBe("L'&eacute;té · « guide » & co")
  })

  it("is never a drawing's: a <title> after the head is not the page's", () => {
    expect(titleOfHtml('<head></head><body><svg><title>a mark</title></svg></body>')).toBeNull()
    expect(titleOfHtml('<body><svg><title>a mark</title></svg></body>')).toBeNull()
    // A page with no <head> and no <body> still names itself.
    expect(titleOfHtml('<title>Notes</title><p>x</p>')).toBe('Notes')
  })

  it('is none when it names nothing', () => {
    for (const title of [
      '',
      '  ',
      'Document',
      'untitled',
      'index.html',
      'Page',
      'Vite + React',
      'New Tab'
    ])
      expect(titleOfHtml(`<head><title>${title}</title></head>`)).toBeNull()
    expect(titleOfHtml('<head><title>Page layout rules</title></head>')).toBe('Page layout rules')
    expect(titleOfHtml('<p>no title at all</p>')).toBeNull()
  })

  it('is cut on a word when it runs long', () => {
    const long = `${'word '.repeat(40)}end`
    const title = titleOfHtml(`<title>${long}</title>`)!
    expect(title.length).toBeLessThanOrEqual(MAX_NAME_CHARS)
    expect(title).toMatch(/word…$/)
  })
})

describe('what a reader sees', () => {
  it('leaves out the head, the styles, the scripts, the drawings and the comments', () => {
    expect(
      textOfHtml(
        '<head><title>T</title><style>a{}</style></head><body><!-- no --><h1>Late&nbsp;parcels</h1><svg><text>no</text></svg><script>var a = "<p>no</p>"</script><p>One in forty.</p></body>'
      )
    ).toBe('Late parcels One in forty.')
  })
})

describe('the name a page takes from where it is', () => {
  it("is its folder's or its file's, and the folder above one that says nothing", () => {
    expect(nameOfPlace('/work/deck')).toBe('deck')
    expect(nameOfPlace('/work/report.html')).toBe('report.html')
    expect(nameOfPlace('/work/live-memory/page')).toBe('live-memory')
    expect(nameOfPlace('/work/site/dist')).toBe('dist')
    expect(nameOfPlace('/work/kit/index.html')).toBe('kit')
  })
})
