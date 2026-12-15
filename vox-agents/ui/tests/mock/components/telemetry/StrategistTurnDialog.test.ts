import { describe, it, expect } from 'vitest'
import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import StrategistTurnDialog from '@/components/telemetry/strategist/StrategistTurnDialog.vue'
import { isStrategistTurnSpan } from '@/presentation/strategist-turn'
import { parseSpanAttributes } from '@/presentation/telemetry-utils'
import type { Span } from '@/utils/types'
import { ButtonStub, TagStub } from '../../../helpers/stubs.js'
import fixtures from '../../../../../tests/helpers/ui-strategist-turns.json'

const Dialog = defineComponent({
  template: '<div class="p-dialog"><slot name="header" /><slot /></div>',
})

const SelectButton = defineComponent({
  props: ['modelValue', 'options', 'optionLabel', 'optionValue'],
  emits: ['update:modelValue'],
  template: `<div class="p-selectbutton"><button v-for="o in options" :key="o.value" class="filter-opt" @click="$emit('update:modelValue', o.value)">{{ o.label }}</button></div>`,
})

/** Parsed spans of one recorded trace fixture. */
function spansOf(name: string): Span[] {
  return (fixtures.find(f => f.name === name)!.spans as unknown as Span[]).map(parseSpanAttributes)
}

/** Mount the dialog with the given trace spans. */
function mountSpans(spans: Span[]) {
  return mount(StrategistTurnDialog, {
    props: { visible: true, root: spans.find(isStrategistTurnSpan)!, spans },
    global: { stubs: { Dialog, SelectButton, Tag: TagStub, Button: ButtonStub }, directives: { tooltip: {} } },
  })
}

describe('StrategistTurnDialog', () => {
  it('shows changed decisions with their rationale, and unchanged ones only under All', async () => {
    // Turn 327 recorded as a Strategy-mode turn: economic and military strategy lists were replaced.
    const spans = spansOf('llm-327')
    const options = spans.find(s => s.attributes['tool.name'] === 'get-options')!
    options.attributes = { ...options.attributes, 'tool.output': JSON.stringify({
      Strategy: { GrandStrategy: 'Spaceship', EconomicStrategies: ['Expand'], MilitaryStrategies: ['Defend'] },
      Persona: { Boldness: 5, MinorCivCompetitiveness: 7 },
    }) }
    const call = spans.find(s => s.attributes['tool.name'] === 'set-flavors')!
    call.attributes = { ...call.attributes, 'tool.name': 'set-strategy', 'tool.input': JSON.stringify({
      EconomicStrategies: ['Grow'], MilitaryStrategies: ['Attack'], Rationale: 'Shift to **tall growth** now.',
    }) }
    const wrapper = mountSpans(spans)

    const rows = wrapper.findAll('.decision-row')
    const economic = rows.find(row => row.text().includes('Expand') && row.text().includes('Grow'))!
    expect(rows.some(row => row.text().includes('Defend') && row.text().includes('Attack'))).toBe(true)
    // The rationale is rendered as Markdown inside the row it explains.
    expect(economic.find('.decision-why strong').text()).toBe('tall growth')
    expect(economic.find('.decision-why').text()).not.toContain('**')

    const scaleNames = () => wrapper.findAll('.scale-row .decision-name').map(name => name.text())
    expect(scaleNames()).toContain('MinorCivCompetitiveness')
    expect(scaleNames()).not.toContain('Boldness')
    await wrapper.findAll('.filter-opt').find(option => option.text() === 'All')!.trigger('click')
    expect(scaleNames()).toEqual(expect.arrayContaining(['MinorCivCompetitiveness', 'Boldness']))
  })

  it('shows the pacing flags in the header', () => {
    const tags = mountSpans(spansOf('llm-327')).findAll('.p-tag').map(t => t.text())
    expect(tags).toContain('decided')
    expect(tags).toContain('interrupted')
  })

  it('switches between the decisions and the raw attributes in place', async () => {
    const wrapper = mountSpans(spansOf('llm-262'))
    expect(wrapper.find('.turn-layout').exists()).toBe(true)
    await wrapper.find('.p-btn').trigger('click')
    expect(wrapper.find('.turn-layout').exists()).toBe(false)
    expect(wrapper.findAll('.detail-row').length).toBeGreaterThan(0)
    await wrapper.find('.p-btn').trigger('click')
    expect(wrapper.find('.turn-layout').exists()).toBe(true)
  })
})
