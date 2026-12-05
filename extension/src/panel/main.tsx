import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { t } from './i18n.ts'
import './styles.css'

document.documentElement.lang = navigator.language
document.title = t('extensionName')

const root = document.getElementById('root')
if (root === null) throw new Error('panel root missing')
createRoot(root).render(<App />)
