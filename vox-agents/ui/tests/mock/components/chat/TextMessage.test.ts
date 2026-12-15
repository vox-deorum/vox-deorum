import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import TextMessage from '@/components/chat/TextMessage.vue'

describe('TextMessage', () => {
  it('maps roles to display labels, honouring custom labels', () => {
    const user = mount(TextMessage, {
      props: { role: 'user', content: 'hi', userLabel: 'Caesar' },
    })
    expect(user.find('.font-semibold').text()).toBe('Caesar')

    const assistant = mount(TextMessage, {
      props: { role: 'assistant', content: 'hi', agentLabel: 'Rome' },
    })
    expect(assistant.find('.font-semibold').text()).toBe('Rome')

    const system = mount(TextMessage, { props: { role: 'system', content: 'hi' } })
    expect(system.find('.font-semibold').text()).toBe('System')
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

  it('hides an echoed turn prefix while showing the message turn', () => {
    const wrapper = mount(TextMessage, {
      props: { role: 'assistant', content: '[Turn 5] hello world', turn: 12 },
    })
    expect(wrapper.find('.message-content').text()).toBe('hello world')
    expect(wrapper.text()).toContain('Turn 12')
    expect(wrapper.text()).not.toContain('Turn 5')
  })
})
