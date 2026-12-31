import { createRouter, createWebHistory } from 'vue-router'
import { api } from '../api/client'

/** One view serves every newspaper page, so what the person chose to see lasts until they leave them. */
const NewspaperView = () => import('../views/NewspaperView.vue')

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/',
      component: () => import('../views/SessionView.vue'),
      beforeEnter: async () => {
        // The console opens this address at every launch, so it leads to the launch dialog unless a game is running.
        try {
          const { active } = await api.getSessionStatus();
          return active ? '/session' : '/session?setup=launch';
        } catch {
          return '/session';
        }
      }
    },
    {
      path: '/telemetry',
      name: 'telemetry',
      component: () => import('../views/TelemetryView.vue')
    },
    {
      path: '/telemetry/session/:sessionId',
      name: 'telemetry-session',
      component: () => import('../views/TelemetrySessionView.vue')
    },
    {
      path: '/telemetry/database/:filename+',
      name: 'telemetry-database',
      component: () => import('../views/TelemetryDatabaseView.vue')
    },
    {
      path: '/telemetry/database/:filename+/trace/:traceId',
      name: 'telemetry-trace',
      component: () => import('../views/TelemetryTraceView.vue')
    },
    {
      path: '/debug',
      component: () => import('../views/DebugView.vue')
    },
    {
      path: '/debug/writing-desk',
      component: () => import('../views/WritingDeskView.vue')
    },
    {
      path: '/session',
      name: 'session',
      component: () => import('../views/SessionView.vue')
    },
    {
      path: '/config',
      component: () => import('../views/ConfigView.vue')
    },
    {
      path: '/chat',
      component: () => import('../views/ChatView.vue')
    },
    {
      path: '/chat/:sessionId',
      name: 'chat-detail',
      component: () => import('../views/ChatDetailView.vue')
    },
    // These addresses do not start with /newspaper, because the server keeps the issue reader there.
    { path: '/papers', name: 'papers', component: NewspaperView },
    { path: '/papers/:playerID(\\d+)', name: 'paper', component: NewspaperView },
    { path: '/papers/:playerID(\\d+)/:issueId', name: 'paper-issue', component: NewspaperView },
    { path: '/papers/past/:gameID', name: 'past-game', component: NewspaperView },
    { path: '/papers/past/:gameID/:playerID(\\d+)', name: 'past-paper', component: NewspaperView },
    { path: '/papers/past/:gameID/:playerID(\\d+)/:issueId', name: 'past-issue', component: NewspaperView }
  ],
})

export default router
