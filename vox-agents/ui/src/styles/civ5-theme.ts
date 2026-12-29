// Obsidian and teal: the PrimeVue theme preset. Colors come from tokens.css, which switches them for
// dark mode, so light and dark share one mapping here.
import { definePreset } from '@primeuix/themes'
import Aura from '@primeuix/themes/aura'

/** Mix a color into another at a percentage. */
const mix = (color: string, percent: number, into = 'transparent') => `color-mix(in srgb, ${color} ${percent}%, ${into})`

/** An outlined button: `line` and `hoverLine` for the border, `text` for the label. */
const outlinedButton = (line: string, hoverLine: string, text: string, hover: string) => ({
  background: 'transparent',
  hoverBackground: hover,
  activeBackground: hover,
  borderColor: line,
  hoverBorderColor: hoverLine,
  activeBorderColor: hoverLine,
  color: text,
  hoverColor: text,
  activeColor: text,
  focusRing: { color: 'var(--vd-accent)', shadow: 'none' }
})

/** Tinted tag colors for a status. */
const statusTag = (color: string) => ({ background: mix(color, 14), color })

/** Message colors for a status. The fill is opaque so toasts stay readable over the page. */
const statusMessage = (color: string) => ({
  background: mix(color, 10, 'var(--vd-panel)'),
  borderColor: mix(color, 55),
  color,
  shadow: 'none',
  closeButton: { hoverBackground: 'var(--vd-raised)', focusRing: { color: 'var(--vd-accent)', shadow: 'none' } },
  outlined: { color, borderColor: color },
  simple: { color }
})

/** Toast colors for a status, with the detail line in the normal text color. */
const statusToast = (color: string) => {
  const { outlined: _outlined, simple: _simple, ...message } = statusMessage(color)
  return { ...message, detailColor: 'var(--vd-text)', shadow: 'var(--vd-shadow)' }
}

const dangerHover = mix('var(--vd-danger)', 14)

/** Semantic colors shared by both modes. */
const semanticColors = {
  primary: {
    color: 'var(--vd-accent)',
    contrastColor: 'var(--vd-page)',
    hoverColor: 'var(--vd-panel-title)',
    activeColor: 'var(--vd-panel-title)'
  },
  highlight: {
    background: mix('var(--vd-accent)', 13),
    focusBackground: mix('var(--vd-accent)', 20),
    color: 'var(--vd-text)',
    focusColor: 'var(--vd-text)'
  },
  mask: { background: 'var(--vd-scrim)', color: 'var(--vd-text)' },
  formField: {
    background: 'var(--vd-well)',
    disabledBackground: 'var(--vd-raised)',
    filledBackground: 'var(--vd-well)',
    filledHoverBackground: 'var(--vd-well)',
    filledFocusBackground: 'var(--vd-well)',
    borderColor: 'var(--vd-control-line)',
    hoverBorderColor: 'var(--vd-accent)',
    focusBorderColor: 'var(--vd-accent)',
    invalidBorderColor: 'var(--vd-danger)',
    color: 'var(--vd-text)',
    disabledColor: 'var(--vd-text-muted)',
    placeholderColor: 'var(--vd-text-muted)',
    invalidPlaceholderColor: 'var(--vd-danger)',
    iconColor: 'var(--vd-text-muted)',
    shadow: 'none'
  },
  text: {
    color: 'var(--vd-text)',
    hoverColor: 'var(--vd-text)',
    mutedColor: 'var(--vd-text-muted)',
    hoverMutedColor: 'var(--vd-text)'
  },
  content: {
    background: 'var(--vd-panel)',
    hoverBackground: 'var(--vd-raised)',
    borderColor: 'var(--vd-line)',
    color: 'var(--vd-text)',
    hoverColor: 'var(--vd-text)'
  },
  overlay: {
    select: { background: 'var(--vd-panel)', borderColor: 'var(--vd-panel-line)', color: 'var(--vd-text)' },
    popover: { background: 'var(--vd-panel)', borderColor: 'var(--vd-panel-line)', color: 'var(--vd-text)' },
    modal: { background: 'var(--vd-panel)', borderColor: 'var(--vd-panel-line)', color: 'var(--vd-text)' }
  },
  list: {
    option: {
      focusBackground: 'var(--vd-raised)',
      icon: { color: 'var(--vd-text-muted)', focusColor: 'var(--vd-text)' }
    }
  },
  navigation: {
    item: {
      focusBackground: 'var(--vd-raised)',
      activeBackground: 'var(--vd-raised)',
      icon: { color: 'var(--vd-text-muted)', focusColor: 'var(--vd-text)', activeColor: 'var(--vd-text)' }
    },
    submenuIcon: { color: 'var(--vd-text-muted)', focusColor: 'var(--vd-text)', activeColor: 'var(--vd-text)' }
  }
}

/** Button colors: only the filled primary button is teal, so a page shows one clear main action. */
const buttonColors = {
  root: {
    primary: {
      background: 'var(--vd-main)',
      hoverBackground: 'var(--vd-main-hover)',
      activeBackground: 'var(--vd-main-hover)',
      borderColor: 'var(--vd-main-line)',
      hoverBorderColor: 'var(--vd-main-line)',
      activeBorderColor: 'var(--vd-main-line)',
      color: 'var(--vd-main-text)',
      hoverColor: 'var(--vd-main-text)',
      activeColor: 'var(--vd-main-text)',
      focusRing: { color: 'var(--vd-accent)', shadow: 'none' }
    },
    secondary: outlinedButton('var(--vd-control-line)', 'var(--vd-accent)', 'var(--vd-text)', 'var(--vd-raised)'),
    danger: outlinedButton(mix('var(--vd-danger)', 70), 'var(--vd-danger)', 'var(--vd-danger)', dangerHover)
  },
  outlined: {
    primary: { hoverBackground: 'var(--vd-raised)', activeBackground: 'var(--vd-raised)', borderColor: 'var(--vd-control-line)', color: 'var(--vd-text)' },
    secondary: { hoverBackground: 'var(--vd-raised)', activeBackground: 'var(--vd-raised)', borderColor: 'var(--vd-control-line)', color: 'var(--vd-text)' },
    danger: { hoverBackground: dangerHover, activeBackground: dangerHover, borderColor: mix('var(--vd-danger)', 70), color: 'var(--vd-danger)' }
  },
  text: {
    primary: { hoverBackground: 'var(--vd-raised)', activeBackground: 'var(--vd-raised)', color: 'var(--vd-accent)' },
    secondary: { hoverBackground: 'var(--vd-raised)', activeBackground: 'var(--vd-raised)', color: 'var(--vd-text-muted)' },
    danger: { hoverBackground: dangerHover, activeBackground: dangerHover, color: 'var(--vd-danger)' }
  }
}

const neutralTag = { background: 'var(--vd-raised)', color: 'var(--vd-text)' }
const tagColors = {
  primary: neutralTag,
  secondary: neutralTag,
  contrast: neutralTag,
  success: statusTag('var(--vd-ok)'),
  info: statusTag('var(--vd-info)'),
  warn: statusTag('var(--vd-warn)'),
  danger: statusTag('var(--vd-danger)')
}

const messageColors = {
  success: statusMessage('var(--vd-ok)'),
  info: statusMessage('var(--vd-info)'),
  warn: statusMessage('var(--vd-warn)'),
  error: statusMessage('var(--vd-danger)'),
  secondary: { ...statusMessage('var(--vd-text-muted)'), background: 'var(--vd-raised)', borderColor: 'var(--vd-line)' }
}

const toastColors = {
  root: { blur: '0' },
  success: statusToast('var(--vd-ok)'),
  info: statusToast('var(--vd-info)'),
  warn: statusToast('var(--vd-warn)'),
  error: statusToast('var(--vd-danger)')
}

/** Segmented choices: a recessed track with the picked option raised and gold. */
const toggleButtonColors = {
  root: {
    background: 'var(--vd-well)',
    checkedBackground: 'var(--vd-well)',
    hoverBackground: 'var(--vd-well)',
    borderColor: 'var(--vd-control-line)',
    checkedBorderColor: 'var(--vd-control-line)',
    color: 'var(--vd-text-muted)',
    hoverColor: 'var(--vd-text)',
    checkedColor: 'var(--vd-panel-title)'
  },
  content: { checkedBackground: mix('var(--vd-accent)', 18) },
  icon: { color: 'var(--vd-text-muted)', hoverColor: 'var(--vd-text)', checkedColor: 'var(--vd-panel-title)' }
}

const toggleSwitchColors = {
  root: { background: 'var(--vd-control-line)', hoverBackground: 'var(--vd-control-line)', disabledBackground: 'var(--vd-line)' },
  handle: {
    background: 'var(--vd-page)',
    hoverBackground: 'var(--vd-page)',
    checkedBackground: 'var(--vd-page)',
    checkedHoverBackground: 'var(--vd-page)',
    disabledBackground: 'var(--vd-text-muted)'
  }
}

const sliderColors = { handle: { content: { background: 'var(--vd-accent)' } } }
const tooltipColors = { root: { background: 'var(--vd-raised)', color: 'var(--vd-text)' } }
const chipColors = { root: neutralTag, icon: { color: 'var(--vd-text)' }, removeIcon: { color: 'var(--vd-text)' } }

/** Use one set of values for both modes; tokens.css changes the colors underneath. */
const bothModes = <T>(values: T) => ({ light: values, dark: values })

const popupShadow = 'var(--vd-shadow-popup)'

/** Lighten or darken the accent. */
const goldShade = (percent: number, into: 'white' | 'black') => mix('var(--vd-accent)', percent, into)

const Civ5Theme = definePreset(Aura, {
  semantic: {
    disabledOpacity: '0.5',
    focusRing: { width: '2px', style: 'solid', color: 'var(--vd-accent)', offset: '2px' },
    // Gold shades around the accent, for the few PrimeVue parts that ask for a numbered shade.
    primary: {
      50: goldShade(10, 'white'), 100: goldShade(20, 'white'), 200: goldShade(40, 'white'),
      300: goldShade(60, 'white'), 400: goldShade(80, 'white'), 500: 'var(--vd-accent)',
      600: goldShade(85, 'black'), 700: goldShade(70, 'black'), 800: goldShade(55, 'black'),
      900: goldShade(40, 'black'), 950: goldShade(25, 'black')
    },
    // Heights: 34px by default and 28px for size="small", from a 1.5 line height.
    formField: {
      paddingX: '0.75rem',
      paddingY: '0.25rem',
      sm: { fontSize: '0.875rem', paddingX: '0.625rem', paddingY: '0.15625rem' },
      focusRing: { width: '2px', style: 'solid', color: 'var(--vd-accent)', offset: '-1px' }
    },
    list: { option: { padding: '0.375rem 0.75rem' } },
    navigation: { item: { padding: '0.5rem 0.75rem', gap: '0.75rem' } },
    overlay: {
      select: { shadow: popupShadow },
      popover: { shadow: popupShadow },
      navigation: { shadow: popupShadow },
      modal: { borderRadius: '{border.radius.md}', padding: '1rem', shadow: 'var(--vd-shadow)' }
    },
    colorScheme: bothModes(semanticColors)
  },
  components: {
    button: {
      root: { iconOnlyWidth: '2.125rem', sm: { iconOnlyWidth: '1.75rem' }, label: { fontWeight: '700' } },
      colorScheme: bothModes(buttonColors)
    },
    card: {
      root: { borderRadius: '{content.border.radius}', shadow: 'none' },
      body: { padding: '0.875rem' },
      title: { fontSize: '1.4375rem', fontWeight: '600' }
    },
    chip: { colorScheme: bothModes(chipColors) },
    dialog: {
      title: { fontSize: '1.4375rem' },
      footer: { padding: '0.875rem 1rem', gap: '0.5rem' }
    },
    drawer: { root: { background: 'var(--vd-menu)', borderColor: 'var(--vd-line)', shadow: 'none' } },
    message: { text: { fontWeight: '400' }, colorScheme: bothModes(messageColors) },
    paginator: { navButton: { width: '2.125rem', height: '2.125rem' } },
    slider: { colorScheme: bothModes(sliderColors) },
    tabs: { tab: { padding: '0.625rem 0.875rem' } },
    tag: {
      root: { fontSize: '0.875rem', padding: '0.0625rem 0.625rem', borderRadius: '1rem' },
      colorScheme: bothModes(tagColors)
    },
    toast: { colorScheme: bothModes(toastColors) },
    togglebutton: { root: { padding: '0.125rem' , sm: { padding: '0.125rem' } }, content: { padding: '0.0625rem 0.75rem', checkedShadow: 'none', sm: { padding: '0 0.625rem' } }, colorScheme: bothModes(toggleButtonColors) },
    toggleswitch: { colorScheme: bothModes(toggleSwitchColors) },
    toolbar: { root: { background: 'transparent', borderColor: 'transparent', padding: '0' } },
    tooltip: { root: { maxWidth: '20rem', padding: '0.375rem 0.625rem' }, colorScheme: bothModes(tooltipColors) }
  }
})

export default {
  preset: Civ5Theme,
  options: {
    darkModeSelector: '.dark-mode'
  }
}
