import { describe, expect, it } from 'vitest'
import { pageLanding } from './page-landing'
import { isAtHome } from '../../../shared/view-navigation'

describe('where a load of a page\u2019s home landed (PRDCT-6510)', () => {
  it('takes the first navigation of a mount as the landing', () => {
    const landing = pageLanding()
    expect(landing.at).toBe('')
    landing.navigated('https://app.example.test/')
    expect(landing.at).toBe('https://app.example.test/')
  })

  it('keeps the landing when the reader browses on', () => {
    const landing = pageLanding()
    landing.navigated('https://app.example.test/')
    landing.navigated('https://app.example.test/tasks')
    landing.navigated('https://id.example.test/sign-in')
    expect(landing.at).toBe('https://app.example.test/')
  })

  it('takes the landing again on the Home button, wherever it leads this time', () => {
    const landing = pageLanding()
    landing.navigated('https://id.example.test/sign-in')
    landing.navigated('https://app.example.test/callback')
    landing.home()
    landing.navigated('https://app.example.test/dashboard')
    expect(landing.at).toBe('https://app.example.test/dashboard')
  })

  it('reads no landing from a load that failed', () => {
    const landing = pageLanding()
    landing.failed()
    // The reader goes back to an earlier page: that is not the home.
    landing.navigated('https://app.example.test/earlier')
    expect(landing.at).toBe('')
  })

  it('is what makes a redirected home read as home', () => {
    const landing = pageLanding()
    landing.navigated('https://app.example.test/')
    const declared = 'http://app.example.test/'
    expect(isAtHome(declared, 'https://app.example.test/')).toBe(false)
    expect(isAtHome(landing.at, 'https://app.example.test/')).toBe(true)
    expect(isAtHome(landing.at, 'https://app.example.test/tasks')).toBe(false)
  })
})
