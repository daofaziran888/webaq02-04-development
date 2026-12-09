import { createApp } from 'vue'

import App from './App.vue'
import { initRouter } from './router'
import './styles/global.css'

initRouter()

const app = createApp(App)
app.mount('#app')
