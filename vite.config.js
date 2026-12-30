import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { practiceMultiplayer } from './backend/practice-server.mjs'

export default defineConfig({
  plugins: [react(), practiceMultiplayer()],
})
