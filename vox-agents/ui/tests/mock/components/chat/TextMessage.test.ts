import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import TextMessage from '@/components/chat/TextMessage.vue'

describe('TextMessage', () => {
  it('names the speaker for screen readers and shows their civilization in the portrait', () => {
    const wrapper = mount(TextMessage, {
      props: { role: 'assistant', content: 'hi', label: 'Diplomat of the Huns', civ: 'The Huns' },
    })
    expect(wrapper.attributes('aria-label')).toBe('Diplomat of the Huns')
    expect(wrapper.getComponent({ name: 'LeaderPortrait' }).text()).toBe('H')
  })

  it('renders Markdown formatting and removes unsafe markup', () => {
    const content = [
      '**Iron** for ~~old plan~~ gold',
      'next line <img src="x" onerror="alert(1)"><script>alert(2)</script>',
      '',
      '| City | Size |',
      '| --- | --- |',
      '| Rome | 3 |',
    ].join('\n')
    const body = mount(TextMessage, { props: { role: 'assistant', content } }).find('.message-content')

    expect(body.find('strong').text()).toBe('Iron')
    expect(body.find('del').text()).toBe('old plan')
    expect(body.find('br').exists()).toBe(true)
    expect(body.findAll('td').map(cell => cell.text())).toEqual(['Rome', '3'])
    expect(body.find('script').exists()).toBe(false)
    expect(body.find('img').attributes('onerror')).toBeUndefined()
  })

  it('hides an echoed turn prefix', () => {
    const wrapper = mount(TextMessage, { props: { role: 'assistant', content: '[Turn 5] hello world' } })
    expect(wrapper.find('.message-content').text()).toBe('hello world')
  })
})
