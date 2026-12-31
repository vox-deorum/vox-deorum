<script setup lang="ts">
import { computed, defineAsyncComponent, ref, onMounted, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Button from 'primevue/button'
import Drawer from 'primevue/drawer'
import Menu from 'primevue/menu'
import { RouterView } from 'vue-router'
import ConfirmDialog from 'primevue/confirmdialog'
import Toast from 'primevue/toast'
import ExitDialog from './components/shared/ExitDialog.vue'
import { healthStatus, startHealthPolling } from './stores/health'
import { finishServiceSetup, serviceSetupRequest, type ServiceSetupRequest } from './stores/model-catalog'

const SetupWizard = defineAsyncComponent(() => import('./components/config/SetupWizard.vue'))

const route = useRoute()
const router = useRouter()

// At phone widths the menu starts closed and opens over the page instead of pushing it.
const phoneQuery = window.matchMedia('(max-width: 768px)')
const isPhone = ref(phoneQuery.matches)
const drawerVisible = ref(!isPhone.value)
// index.html sets the starting mode before the first paint: dark unless the user chose light.
const isDarkMode = ref(document.documentElement.classList.contains('dark-mode'))
const exitDialog = ref<InstanceType<typeof ExitDialog> | null>(null)
const menuToggle = ref<{ $el: HTMLElement } | null>(null)
// The phone menu's own close button; the Drawer focuses it when the menu opens.
const closeMenuButton = { 'aria-label': 'Close menu', text: true, rounded: true, severity: 'secondary' }

/** Follow the phone breakpoint and switch the menu to the default for the new width. */
phoneQuery.addEventListener('change', event => {
  isPhone.value = event.matches
  drawerVisible.value = !event.matches
})

/** On phones, return keyboard focus to the menu button after the menu closes. */
const onDrawerHide = () => {
  if (isPhone.value) menuToggle.value?.$el.focus()
}

/** Open a page, closing the overlay menu on phones. */
const go = (path: string) => {
  if (isPhone.value) drawerVisible.value = false
  router.push(path)
}

/** Ask what to exit, closing the overlay menu on phones. */
const askExit = () => {
  if (isPhone.value) drawerVisible.value = false
  void exitDialog.value?.ask()
}

/** After the player quits Civ V, ask once whether to exit Vox Deorum too. A reload does not ask again. */
watch(() => healthStatus.value, async status => {
  const quitAt = status?.playerQuitAt
  if (!quitAt || localStorage.getItem('askedAfterQuit') === String(quitAt)) return
  if (await exitDialog.value?.ask(true)) localStorage.setItem('askedAfterQuit', String(quitAt))
})

/** The service a model list asked to set up. It stays while the wizard closes. */
const shownSetup = shallowRef<ServiceSetupRequest | null>(null)
watch(serviceSetupRequest, request => {
  if (request) shownSetup.value = request
})
// The list that asked is gone with its page.
watch(() => route.path, () => finishServiceSetup(null))

/** Toggle dark mode and remember the choice. */
const toggleDarkMode = () => {
  isDarkMode.value = !isDarkMode.value
  document.documentElement.classList.toggle('dark-mode', isDarkMode.value)
  localStorage.setItem('darkMode', isDarkMode.value.toString())
}

// Start health polling for the life of the page.
onMounted(() => {
  startHealthPolling()
})

/** Build a menu entry for a page, marking it while that page or one below it is open. */
const pageItem = (label: string, icon: string, path: string) => ({
  label,
  icon,
  current: route.path === path || route.path.startsWith(`${path}/`),
  command: () => go(path)
})

/** Build a menu entry that opens an outside page in a new tab. */
const linkItem = (label: string, icon: string, url: string) => ({
  label,
  icon,
  class: 'menu-external',
  command: () => window.open(url, '_blank')
})

/** Expose the current page to styles and assistive technology. */
const menuPassThrough = {
  item: ({ context }: { context: { item: { current?: boolean } } }) => ({
    'aria-current': context.item.current ? 'page' : undefined
  })
}

// Navigation menu items formatted for PrimeVue Menu component
const menuItems = computed(() => [
  {
    label: 'System',
    items: [
      pageItem('Play', 'pi pi-play', '/session'),
      pageItem('Chat', 'pi pi-comments', '/chat'),
      pageItem('Newspaper', 'pi pi-megaphone', '/papers'),
      pageItem('Telemetry', 'pi pi-chart-line', '/telemetry'),
      pageItem('Debug', 'pi pi-wrench', '/debug'),
      pageItem('Settings', 'pi pi-cog', '/config'),
      { label: 'Exit', icon: 'pi pi-power-off', command: askExit }
    ]
  },
  {
    label: 'Links',
    items: [
      linkItem('Documentation', 'pi pi-question-circle', 'https://github.com/vox-deorum/vox-deorum/blob/main/README.md'),
      linkItem('Report Issues', 'pi pi-exclamation-triangle', 'https://github.com/CIVITAS-John/vox-deorum/issues/new'),
      linkItem('Replay Viewer', 'pi pi-video', 'https://vox-deorum.github.io/vox-deorum-replay/')
    ]
  }
])

const toggleDrawer = () => {
  drawerVisible.value = !drawerVisible.value
}
</script>

<template>
  <div class="app-container">
    <!-- Global ConfirmDialog for all components -->
    <ConfirmDialog />
    <!-- Global Toast for notifications -->
    <Toast />
    <ExitDialog ref="exitDialog" />
    <!-- Connects one more service for the model list that asked, over any page -->
    <SetupWizard
      v-if="shownSetup"
      v-bind="shownSetup"
      :visible="!!serviceSetupRequest"
      @update:visible="finishServiceSetup(null)"
      @connected="finishServiceSetup"
    />

    <!-- Menu Toggle Button -->
    <Button
      ref="menuToggle"
      icon="pi pi-bars"
      aria-label="Open menu"
      aria-controls="app-menu"
      :aria-expanded="drawerVisible"
      @click="toggleDrawer"
      text
      severity="secondary"
      class="p-button-rounded menu-toggle"
      v-tooltip="isPhone ? null : 'Toggle Menu'"
    />

    <!-- PrimeVue Drawer with Menu -->
    <Drawer
      v-model:visible="drawerVisible"
      position="left"
      :dismissable="isPhone"
      :modal="isPhone"
      :show-close-icon="isPhone"
      :close-button-props="closeMenuButton"
      id="app-menu"
      :aria-label="isPhone ? 'Menu' : undefined"
      class="app-menu"
      @hide="onDrawerHide"
    >
      <template #header>
        <div class="app-brand">
          <img src="/favicon.ico" alt="" width="36" height="36" />
          <h2>Vox Deorum</h2>
        </div>
      </template>

      <!-- PrimeVue Menu Component -->
      <Menu :model="menuItems" :pt="menuPassThrough" class="w-full border-none" />

      <template #footer>
        <div class="flex flex-column gap-2">
          <div class="flex align-items-center justify-content-between text-small">
            <span class="app-status" :class="{ offline: !healthStatus }">
              <i :class="healthStatus ? 'pi pi-check-circle' : 'pi pi-times-circle'"></i>
              {{ healthStatus ? 'Connected' : 'Disconnected' }}
            </span>
            <span class="text-muted">v{{ healthStatus?.version || 'Unknown' }}</span>
          </div>
          <Button
            :icon="isDarkMode ? 'pi pi-sun' : 'pi pi-moon'"
            @click="toggleDarkMode"
            text
            severity="secondary"
            class="w-full"
            :label="isDarkMode ? 'Light Mode' : 'Dark Mode'"
          />
        </div>
      </template>
    </Drawer>

    <!-- Main Content Area -->
    <main class="main-content" :class="{ 'drawer-open': drawerVisible && !isPhone }">
      <div class="page-content h-full">
        <RouterView />
      </div>
    </main>
  </div>
</template>

<style scoped>
.app-container {
  height: 100vh;
  display: flex;
}

.menu-toggle {
  position: fixed;
  top: calc(var(--vd-page-pad) + 0.125rem);
  left: calc(var(--vd-page-pad) - 0.5rem);
  z-index: 1100;
}

.main-content {
  flex: 1;
  height: 100vh;
  overflow-y: auto;
  transition: margin-left 0.3s;
}

.main-content.drawer-open {
  margin-left: var(--vd-menu-width);
}

.page-content {
  /* How far a page title moves right to clear the menu button while the menu is hidden. */
  --menu-button-room: 2.5rem;

  padding: var(--vd-page-pad);
}

/* Player pages keep a readable width on large screens. */
.page-content > :deep(:not(.page-dense, .chat-detail-container, .paper-reader)) {
  --page-width: 80rem;
  /* The space beside a centered page already clears some or all of the button. */
  --menu-button-room: clamp(0rem, 2.5rem - (100vw - 2 * var(--vd-page-pad) - var(--page-width)) / 2, 2.5rem);

  max-width: var(--page-width);
  margin-inline: auto;
}
</style>
