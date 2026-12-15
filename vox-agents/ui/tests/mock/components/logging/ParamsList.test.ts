import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import ParamsList from '@/components/logging/ParamsList.vue'

describe('ParamsList', () => {
  it('renders nested objects, arrays and absent values as visible text', () => {
    const wrapper = mount(ParamsList, {
      props: {
        params: {
          seat: { name: 'Askia', turn: 7 },
          tags: ['war', 'trade'],
          none: null,
          unknown: undefined,
        },
      },
    })

    const text = wrapper.text()
    expect(text).toContain('seat: ')
    expect(text).toContain('name: "Askia"')
    expect(text).toContain('turn: 7')
    expect(text).toContain('tags: ')
    expect(text).toContain('[0]: "war"')
    expect(text).toContain('[1]: "trade"')
    expect(text).toContain('none: null')
    expect(text).toContain('unknown: undefined')
  })
})
