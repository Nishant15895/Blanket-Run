import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './config' // validates env vars and warns if any are missing
import './index.css'
import App from './App'

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element in index.html.')

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
