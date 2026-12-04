import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'
import './legacy.css'

createRoot(document.getElementById('root')!).render(<App />)
