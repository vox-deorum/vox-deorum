import { createApp } from 'vue'
import App from './App.vue'
import router from './router'
import PrimeVue from 'primevue/config'
import ConfirmationService from 'primevue/confirmationservice'
import ToastService from 'primevue/toastservice'
import Tooltip from 'primevue/tooltip'
import Civ5Theme from './styles/civ5-theme'
import 'primeicons/primeicons.css'
import 'primeflex/primeflex.css'
import './styles/global.css'
import './styles/states.css'
import './styles/data-table.css'
import './styles/panel.css'
import './styles/writing-desk.css'
import './styles/chat.css'
import './styles/deal.css'
import './styles/chat-launch.css'
import './styles/config.css'
import './styles/strategist-turn.css'

// Configure and mount the application, with the Civ5-inspired PrimeVue theme.
const app = createApp(App)
app.use(PrimeVue, {
  theme: Civ5Theme
})
app.use(ConfirmationService)
app.use(ToastService)
app.directive('tooltip', Tooltip)
app.use(router)
app.mount('#app')
